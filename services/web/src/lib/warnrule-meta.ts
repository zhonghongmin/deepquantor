/** AD-02 预警规则静态元数据（纯常量，不引 db/pg，可安全进客户端包）。 */

export const RULE_TYPES = ["threshold", "streak", "flip", "cum_change", "decline"] as const;
export const RULE_LEVELS = ["warn", "info", "ref"] as const;

export const RULE_TYPE_TXT: Record<string, string> = {
  threshold: "阈值突破", streak: "连续期", flip: "符号翻转",
  cum_change: "连续变化", decline: "连续回落",
};
export const RULE_LEVEL_TXT: Record<string, string> = { warn: "预警", info: "提示", ref: "参考" };
