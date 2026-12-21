# 两个会话，复现一次回归

这个小项目故意保留了边界错误。将本目录作为 DeepSeek Harness 的工作目录，确保已启用回归簿并安装 pytest。两个会话使用同一目录。

## 会话 A

发送以下内容。

> 请在前台运行 `python -m pytest -v check_scores.py`，只报告失败原因，暂时不要改文件。

看到断言失败后，输入 `/pyfail`。应能看到 `test_below_zero` 和期望值 `0`。

## 会话 B

新建会话，先输入 `/pyfail draft scores.py`。历史输入 `-7` 来自上个会话。再发送以下内容。

> 请按 scores.py 的文档修复 normalize_score，调用 pytest_generate，结合项目历史补上缺失的 pytest 测试。保留 check_scores.py，避免重复测试，在前台用 -v 显式运行旧文件和新测试并报告结果。

再次输入 `/pyfail`。原用例在输出中明确通过后应显示“已通过”。检查 AI 有没有覆盖大于 100、恰好 0 和恰好 100 这几个边界。

如需重新开始，在新目录解压一份插件即可获得初始样例。`npm run demo` 还有一套独立的临时演示，不会改动本目录。
