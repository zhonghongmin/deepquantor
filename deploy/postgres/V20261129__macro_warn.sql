-- =========================================================
-- V20261129__macro_warn.sql
-- AD-14 / AD-02（MACRO-OBS）：指标监控预警规则 + 命中日志
-- 口径源：《需求文档》§5.9.3 P10 两区稿 + §5.2.4 R-AD-17
-- 铁律（D-19 / D-25）：预警命中不写 signal.macro_signal、不触发
--   confidence_delta、不触发调仓；规则配置写入独立存储。
-- =========================================================

-- 预警规则配置（AD-02 #datamgmt 维护；指标/细项必须存在于数据项字典）
CREATE TABLE IF NOT EXISTS signal.macro_warn_rule (
    rule_code      VARCHAR(8)    NOT NULL PRIMARY KEY,  -- 编号 AL-nn，新增 = 当前最大编号 + 1（R-AD-17）
    indicator      VARCHAR(32)   NOT NULL,              -- 指标 / 细项编码，须在数据项字典中（自由填写抛错）
    rule_type      VARCHAR(16)   NOT NULL,              -- threshold / streak / flip / cum_change / decline
    condition_json JSONB         NOT NULL,              -- 触发条件（阈值 / 连续期数 / 方向等，参数化不改代码）
    level          VARCHAR(8)    NOT NULL,              -- warn 预警 / info 提示 / ref 参考
    enabled        BOOLEAN       NOT NULL DEFAULT TRUE, -- 启停即时生效（R-AD-17）
    created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);
COMMENT ON TABLE signal.macro_warn_rule IS '指标监控预警规则（AD-02）；命中评估只读本表，写入命中日志表，零写回 macro_signal（D-25）';

-- 预警命中日志（AD-14 #macro 只读展示；字段=时间/规则编号/指标/触发情况/级别）
CREATE TABLE IF NOT EXISTS signal.macro_warn_hit (
    as_of      VARCHAR(10)  NOT NULL,               -- 适用批次（月频，signal.macro_signal.as_of 同口径）
    rule_code  VARCHAR(8)   NOT NULL,               -- 规则编号
    period     VARCHAR(10)  NOT NULL,               -- 触发数据期（YYYY-MM）
    indicator  VARCHAR(32)  NOT NULL,               -- 指标 / 细项编码
    detail     VARCHAR(200) NOT NULL,               -- 触发情况文案
    level      VARCHAR(8)   NOT NULL,               -- warn / info / ref
    run_id     VARCHAR(40),                          -- 跑批标识（trace）
    hit_time   TIMESTAMPTZ  NOT NULL DEFAULT now(), -- 日志时间
    PRIMARY KEY (as_of, rule_code, period)
);
CREATE INDEX IF NOT EXISTS idx_macro_warn_hit_asof ON signal.macro_warn_hit (as_of);
COMMENT ON TABLE signal.macro_warn_hit IS '预警命中日志（AD-14，月频批次评估产出）；只读展示，不反写任何信号字段';

-- 初始规则 8 条（PRD §5.9.3 P10；AL-01~08，阈值参数化，改写与增删无需改代码）
INSERT INTO signal.macro_warn_rule (rule_code, indicator, rule_type, condition_json, level, enabled)
VALUES
    ('AL-01', 'CPI',        'threshold',  '{"or": [{"op": ">", "value": 1.2}]}',                                'warn', TRUE),
    ('AL-02', 'CPI',        'streak',     '{"op": ">=", "value": 1.0, "n": 3}',                                 'info', TRUE),
    ('AL-03', 'PMI',        'streak',     '{"op": ">=", "value": 50,  "n": 3}',                                 'warn', TRUE),
    ('AL-04', 'PMI',        'threshold',  '{"or": [{"op": "<", "value": 49.5}, {"op": ">", "value": 50.5}]}',   'info', TRUE),
    ('AL-05', 'PPI',        'cum_change', '{"n": 3, "pct": 1.0}',                                               'ref',  TRUE),
    ('AL-06', 'M1M2_GAP',   'flip',       '{}',                                                                 'info', TRUE),
    ('AL-07', 'CRED_ENT_YOY','decline',   '{"n": 2}',                                                           'info', TRUE),
    ('AL-08', 'PMI_ORDER',  'threshold',  '{"or": [{"op": "<", "value": 49}, {"op": ">", "value": 51}]}',       'info', TRUE)
ON CONFLICT (rule_code) DO NOTHING;
