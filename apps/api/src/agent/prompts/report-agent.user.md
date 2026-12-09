请为当前工作空间生成一份「{{report_label}}」。

## 任务参数
- 建议标题：{{suggested_title}}
- 报告周期：{{report_label}}（{{report_type}}）
- 统计口径：{{period_scope_label}}
- 统计区间：{{start_iso}} 至 {{end_iso}}（{{timezone}}，当前时间 {{current_time}}）
- 覆盖分组：{{groups_text}}
- 单次检索上限参考：最多 {{max_documents}} 篇

## 报告写作要求（用户配置）
{{user_report_prompt}}

## 建议检索起点
先执行 `{{initial_search_cmd}}` 查看当期文章；检索分析完成后，将最终报告写入 `reports/draft.md`，并将引用文章 ID 列表写入 `reports/sources.json`。
