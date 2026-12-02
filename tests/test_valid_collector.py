"""valid_collector 细项采集测试（R-AD-18 全细项落地验证，2026-12-02 D1）。

覆盖（全部离线，不访问网络）：
  - press_period：区间稿取截止月 / 单月稿 / 1—2 月合并稿期次语义 / 无期次
  - _parse_press_piece：工业利润稿正文正/负同比、固投稿含电力与不含电力口径、
    PPI/社零附表行解析、细分行业行不污染（整行等值）、1—2 月合并稿跳过、
    解析失败返回空集（不补零不编造）
  - 映射完整性：VALID_CODE_META 24 码含 8 个新增码；NBS_VALID_TABLES 含 6 个
    新映射；TRADE 两码 source 已换 esData；valid 侧无金十残留
  - collect_valid 双路合并接线（stub 采集函数）
  - 防造假静态护栏：采集/入库源码无 fillna/ffill/interpolate 等填充逻辑
"""
from __future__ import annotations

import inspect

import pytest
from bs4 import BeautifulSoup

from dq.data.valid_collector import (
    NBS_VALID_TABLES,
    RETAIL_SUB_ROWS,
    _parse_press_piece,
    collect_valid,
    press_period,
)
from dq.data.valid_ingest import VALID_CODE_META, load_seed

# ---------------------------------------------------------------- press_period

PIECE_TITLE = "2026年1—10月份全国规模以上工业企业利润增长16.0%"
SINGLE_TITLE = "2026年10月份工业生产者出厂价格同比下降2.9%"


class TestPressPeriod:
    def test_range_title_takes_end_month(self):
        # 区间稿「1—10月」→ 截止月 10（aux.MONTH_RE 只认单月会失配，此处必须取截止月）
        assert press_period(PIECE_TITLE) == "2026-10"

    def test_single_month_title(self):
        assert press_period(SINGLE_TITLE) == "2026-10"

    def test_jan_feb_merged_title_end_month(self):
        # 1—2 月合并稿期次为 2 月（是否采数值由附表列数判断，期次语义必须取截止月）
        assert press_period("2026年1—2月份社会消费品零售总额增长3.5%") == "2026-02"

    def test_em_dash_and_hyphen_variants(self):
        assert press_period("2026年1-10月份全国固定资产投资基本情况") == "2026-10"
        assert press_period("2026年1–10月份全国固定资产投资基本情况") == "2026-10"

    def test_no_month_returns_none(self):
        assert press_period("国民经济运行情况新闻发布会实录") is None
        assert press_period("") is None
        assert press_period(None) is None


# ---------------------------------------------------------------- _parse_press_piece

def _soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, "html.parser")


class TestParseProfit:
    def test_positive_growth(self):
        html = "<p>1—10月份，制造业实现利润总额 51137.5 亿元，增长 17.5%。</p>"
        assert _parse_press_piece("profit", _soup(html)) == {"IND_PROFIT_MFG_YOY": 17.5}

    def test_negative_decline(self):
        html = "<p>制造业实现利润总额 48000.0 亿元，下降 4.2%。</p>"
        assert _parse_press_piece("profit", _soup(html)) == {"IND_PROFIT_MFG_YOY": -4.2}

    def test_tongbi_wording(self):
        html = "<p>制造业实现利润总额 51137.5 亿元，同比增长 17.5%。</p>"
        assert _parse_press_piece("profit", _soup(html)) == {"IND_PROFIT_MFG_YOY": 17.5}

    def test_parse_failure_returns_empty(self):
        # 正文残缺/改版：返回空集该期跳过，禁止编造数值（R-AD-18）
        assert _parse_press_piece("profit", _soup("<p>正文缺失</p>")) == {}
        assert _parse_press_piece("profit", _soup("")) == {}


class TestParseFai:
    def test_incl_power_growth(self):
        # 2026 年稿口径：基础设施投资（含电力）同比增长
        html = ("<p>基础设施投资（不含电力、热力、燃气及水生产和供应业）同比增长 2.4%。</p>")
        assert _parse_press_piece("fai", _soup(html)) == {"FAI_INFRA_YOY": 2.4}

    def test_excl_power_decline(self):
        # 历史稿口径：基础设施投资（口径详见附注 1）同比下降 → 负值
        html = "<p>基础设施投资（口径详见附注 1 ）同比下降 5.1%。</p>"
        assert _parse_press_piece("fai", _soup(html)) == {"FAI_INFRA_YOY": -5.1}

    def test_no_false_match_on_private_realty_title_text(self):
        # 正文只有民间/房地产投资句式时不得误匹配出基建值
        html = "<p>民间固定资产投资同比下降 1.2%。房地产开发投资下降 10.4%。</p>"
        assert _parse_press_piece("fai", _soup(html)) == {}

    def test_parse_failure_returns_empty(self):
        assert _parse_press_piece("fai", _soup("<p>正文残缺</p>")) == {}


def _press_table(rows: list[tuple[str, list[float]]]) -> str:
    trs = "".join(
        "<tr><td>{}</td>{}</tr>".format(
            label, "".join(f"<td>{v}</td>" for v in vals)
        )
        for label, vals in rows
    )
    return f"<table>{trs}</table>"


class TestParseTablePieces:
    def test_ppi_three_categories(self):
        # 附表列序：环比 / 同比 / 累计 → 取 vals[1]；特征词「工业生产者出厂价格」
        # 须在表内文本（真实稿附表标题行含此词），命中含特征词的第一张表即止
        html = ("<table><tr><th>工业生产者出厂价格分类指数</th></tr>"
                "<tr><td>采掘</td><td>100.8</td><td>104.5</td><td>103.1</td></tr>"
                "<tr><td>原材料</td><td>99.5</td><td>98.2</td><td>99.0</td></tr>"
                "<tr><td>加工</td><td>99.9</td><td>101.3</td><td>100.6</td></tr></table>")
        assert _parse_press_piece("ppi", _soup(html)) == {
            "PPI_MINING_YOY": 104.5,
            "PPI_RAWMAT_YOY": 98.2,
            "PPI_PROC_YOY": 101.3,
        }

    def test_ppi_substring_rows_do_not_pollute(self):
        # 整行等值匹配：含「原材料」「加工」子串的细分行业行不得命中三大门类码
        html = _press_table([
            ("石油、煤炭及其他燃料加工业", [99.0, 97.5, 98.3]),
            ("其他工业原材料及半成品类", [99.6, 100.2, 99.8]),
        ])
        assert _parse_press_piece("ppi", _soup(html)) == {}

    def test_retail_current_month_yoy(self):
        # 社零附表列序：当月绝对量 / 当月同比 / 累计绝对量 / 累计同比 → 取 vals[1]
        html = _press_table([
            ("汽车类", [4802.0, 6.2, 41000.0, 5.1]),
            ("家用电器和音像器材类", [890.0, 12.9, 7600.0, 11.0]),
        ])
        assert _parse_press_piece("retail", _soup(html)) == {
            "RETAIL_CAR_YOY": 6.2,
            "RETAIL_APPL_YOY": 12.9,
        }

    def test_retail_jan_feb_merged_release_skipped(self):
        # 1—2 月合并稿只有一组列（累计绝对量/累计同比）→ 列数不足跳过，
        # 禁止以累计同比冒充当月同比（R-AD-18）
        html = _press_table([
            ("汽车类", [41000.0, 5.1]),
            ("家用电器和音像器材类", [7600.0, 11.0]),
        ])
        assert _parse_press_piece("retail", _soup(html)) == {}

    def test_retail_substring_rows_do_not_pollute(self):
        # 整行等值匹配：细分行不得污染「汽车类」
        html = _press_table([
            ("新能源汽⻋类", [1200.0, 25.0, 9000.0, 20.0]),
        ])
        assert _parse_press_piece("retail", _soup(html)) == {}

    def test_retail_row_map_exact_labels(self):
        assert RETAIL_SUB_ROWS == {"汽车类": "RETAIL_CAR_YOY",
                                   "家用电器和音像器材类": "RETAIL_APPL_YOY"}


# ---------------------------------------------------------------- 映射完整性

NEW_8_CODES = {
    "IND_PROFIT_STOCK",
    "IND_PROFIT_MFG_YOY",
    "RETAIL_CAR_YOY",
    "RETAIL_APPL_YOY",
    "IND_VA_MINING_YOY",
    "IND_VA_MFG_YOY",
    "IND_VA_UTIL_YOY",
    "FAI_INFRA_YOY",
}


class TestMappingCompleteness:
    def test_meta_has_24_codes_with_new_8(self):
        assert len(VALID_CODE_META) >= 24
        assert NEW_8_CODES <= set(VALID_CODE_META)

    def test_trade_source_switched_to_esdata(self):
        # 金十接口已在 akshare 1.20.42 移除：TRADE 两码必须换 esData 源
        assert VALID_CODE_META["TRADE_EXP_YOY"][2] == "nbs-esData"
        assert VALID_CODE_META["TRADE_IMP_YOY"][2] == "nbs-esData"
        assert VALID_CODE_META["TRADE_EXP_YOY"][2] != "jin10"
        assert VALID_CODE_META["TRADE_IMP_YOY"][2] != "jin10"

    def test_nbs_tables_have_6_new_mappings(self):
        # 本次 +6 条目录树映射
        for key in ("IND_PROFIT_STOCK", "IND_VA_MINING_YOY", "IND_VA_MFG_YOY",
                    "IND_VA_UTIL_YOY", "TRADE_EXP_YOY", "TRADE_IMP_YOY"):
            assert key in NBS_VALID_TABLES, f"{key} 缺少 NBS 目录树映射"

    def test_press_only_codes_have_press_source(self):
        # 新闻稿唯一官方来源的码，source 必须标注 nbs-新闻稿
        for code in ("PPI_MINING_YOY", "PPI_RAWMAT_YOY", "PPI_PROC_YOY",
                     "IND_PROFIT_MFG_YOY", "RETAIL_CAR_YOY", "RETAIL_APPL_YOY",
                     "FAI_INFRA_YOY"):
            assert VALID_CODE_META[code][2] == "nbs-新闻稿", code

    def test_no_jin10_call_in_valid_modules(self):
        # 金十残留检查：只查代码调用（docstring 中「原金十接口已移除」的说明不算残留）
        import dq.data.valid_collector as vc
        import dq.data.valid_ingest as vi

        for mod in (vc, vi):
            src = inspect.getsource(mod)
            assert "_jin10(" not in src, mod.__name__
            assert "fetch_exp_jin10" not in src and "fetch_imp_jin10" not in src

    def test_collector_has_no_collect_trade_yoy(self):
        import dq.data.valid_collector as vc

        assert not hasattr(vc, "collect_trade_yoy")

    def test_collector_no_jin10_ascii_token(self):
        # 源码（除中文注释外）不得含 jin10 调用痕迹；docstring 中提到的
        # 「macro_china_exports_yoy 已移除」属于换源说明，不检查
        import dq.data.valid_collector as vc

        src = inspect.getsource(vc)
        assert "_jin10" not in src and "jin10(" not in src

    def test_seed_codes_subset_of_meta(self):
        # 旧 16 码 seed 必须全部仍登记在 VALID_CODE_META（降级链路可用）
        assert set(load_seed()) <= set(VALID_CODE_META)

    def test_stock_margin_mfg_meta_semantics(self):
        # 口径注释一致性：存货为存量同比、制造业利润为新闻稿累计同比
        assert VALID_CODE_META["IND_PROFIT_STOCK"][0] == "工业企业产成品存货同比"
        assert VALID_CODE_META["IND_PROFIT_MFG_YOY"][0] == "制造业利润总额累计同比"
        assert VALID_CODE_META["FAI_INFRA_YOY"][0].startswith("基础设施投资同比")
        assert VALID_CODE_META["IND_PROFIT_MARGIN"][0] == "工业企业营业收入利润率"


# ---------------------------------------------------------------- collect_valid 双路接线

class TestCollectValidWiring:
    def test_two_paths_merged(self, monkeypatch):
        import dq.data.valid_collector as vc

        monkeypatch.setattr(vc, "collect_nbs_valid",
                            lambda months: {"IND_VA_YOY": {"2026-09": 5.6}})
        monkeypatch.setattr(vc, "collect_press_subs",
                            lambda months: {"FAI_INFRA_YOY": {"2026-09": -5.1}})
        merged = collect_valid(120)
        assert merged["IND_VA_YOY"] == {"2026-09": 5.6}
        assert merged["FAI_INFRA_YOY"] == {"2026-09": -5.1}

    def test_press_overrides_never_silently_drop_esdata_path(self, monkeypatch):
        # 两路码集不相交（esData 目录树码 vs 新闻稿码），合并后各自保留
        import dq.data.valid_collector as vc

        monkeypatch.setattr(vc, "collect_nbs_valid",
                            lambda months: {"TRADE_EXP_YOY": {"2026-09": 8.3}})
        monkeypatch.setattr(vc, "collect_press_subs",
                            lambda months: {"IND_PROFIT_MFG_YOY": {"2026-10": 17.5}})
        merged = collect_valid(120)
        assert set(merged) == {"TRADE_EXP_YOY", "IND_PROFIT_MFG_YOY"}


# ---------------------------------------------------------------- collect_press_subs 翻页解析

class TestCollectPressSubs:
    def test_single_page_profit_hit(self, monkeypatch):
        import dq.data.aux_collector as aux
        import dq.data.valid_collector as vc

        title = "2026年1—10月份全国规模以上工业企业利润增长16.0%"
        body = "<p>制造业实现利润总额 51137.5 亿元，增长 17.5%。</p>"
        monkeypatch.setattr(aux, "stats_page", lambda page: [(title, "http://x/1")] if page == 0 else [])
        monkeypatch.setattr(aux, "soup", lambda url: _soup(body))
        monkeypatch.setattr("time.sleep", lambda s: None)  # 跳过 0.15s 限速
        out = vc.collect_press_subs(months=24, max_pages=3)
        assert out == {"IND_PROFIT_MFG_YOY": {"2026-10": 17.5}}

    def test_stop_when_page_older_than_start(self, monkeypatch):
        import dq.data.aux_collector as aux
        import dq.data.valid_collector as vc

        # 首页最老期 2024-01 < start(近 24 期) → 解析完当页即停，不翻第 2 页
        title = "2024年1—1月份全国规模以上工业企业利润增长10.0%"
        calls = {"pages": 0}

        def fake_stats_page(page):
            calls["pages"] += 1
            return [(title, "http://x/old")] if page == 0 else []

        monkeypatch.setattr(aux, "stats_page", fake_stats_page)
        monkeypatch.setattr(aux, "soup", lambda url: _soup(
            "<p>制造业实现利润总额 50000.0 亿元，增长 10.0%。</p>"))
        vc.collect_press_subs(months=24, max_pages=5)
        assert calls["pages"] == 1

    def test_parse_failure_keeps_no_fake_value(self, monkeypatch):
        import dq.data.aux_collector as aux
        import dq.data.valid_collector as vc

        title = "2026年1—10月份全国固定资产投资基本情况"
        monkeypatch.setattr(aux, "stats_page",
                            lambda page: [(title, "http://x/1")] if page == 0 else [])
        monkeypatch.setattr(aux, "soup", lambda url: _soup("<p>正文残缺</p>"))
        out = vc.collect_press_subs(months=24, max_pages=2)
        assert out == {}  # 解析失败该期跳过，无编造值


# ---------------------------------------------------------------- 防造假静态护栏

class TestNoFabrication:
    FORBIDDEN = ("fillna", "ffill", "bfill", "interpolate", ".pad(")

    def _assert_clean(self, mod):
        src = inspect.getsource(mod)
        for token in self.FORBIDDEN:
            assert token not in src, f"{mod.__name__} 含填充逻辑 {token}"

    def test_collector_no_filling_logic(self):
        import dq.data.valid_collector as vc

        self._assert_clean(vc)

    def test_ingest_no_filling_logic(self):
        import dq.data.valid_ingest as vi

        self._assert_clean(vi)

    def test_data_to_rows_skips_nan_not_zero_fill(self):
        # 缺失期（NaN）跳过而非补零（N-AD13-01）；未登记码不入库
        from dq.data.valid_ingest import data_to_rows

        rows = data_to_rows({"FAI_INFRA_YOY": {"2026-08": float("nan"),
                                               "2026-09": -5.1}})
        assert [r["period"] for r in rows] == ["2026-09"]
        assert rows[0]["val"] == -5.1
        assert data_to_rows({"NOT_REGISTERED": {"2026-09": 0.0}}) == []

    def test_out_of_range_infra_value_rejected(self):
        from dq.data.valid_ingest import audit_range

        # 编造值（如把缺失期填 0）若混入会被值域体检拦住；0 本身合法区间内，
        # 故此处验证体检确实对全部 24 码生效
        bad = audit_range({code: {"2026-09": 9999.0} for code in VALID_CODE_META})
        assert len(bad) == len(VALID_CODE_META)
