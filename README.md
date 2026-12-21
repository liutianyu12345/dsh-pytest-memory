# 回归簿 · Vibe Coding 交付验收

**AI 写完一段 Python 代码后，用原始需求决定它能不能交付。** 回归簿是一个 DeepSeek Harness 插件。它把需求清单、独立验收用例和跨会话的 pytest 失败记录汇总成一份报告，标明哪些要求已验证、哪个步骤失败，以及还缺什么证据。

[快速试用](#快速试用) · [评分验收示例](demo/acceptance/pyfail.accept.json) · [安装与命令参考](docs/usage.md)

## 它解决什么问题

Vibe Coding 中，AI 常常同时写实现和测试。如果两处一起漏掉了同一个边界，测试全绿也会放过错误。回归簿用用户确认的需求清单单独执行验收，并保留之前会话踩过的坑。

我用一个评分脚本做了对照。业务规则要求超过 **100 分**就拒绝录入。故意把实现改成超过 **101 分**才拒绝，原有测试依然通过。

| 检查 | 有边界错误的版本 | 修复后 |
| --- | --- | --- |
| 原有 pytest 用例 | 5/5 通过 | 5/5 通过 |
| 独立验收用例「拒绝 101 分」 | 失败，未抛出预期异常 | 通过 |
| 交付结论 | **验收失败** | **通过** |

同一流程也适用于用 AI 编写的科研数据处理脚本。可以把输入清洗、计算边界和结果汇总写成独立用例，再检查整条流程的输出。

## 快速试用

可以先用 CLI 验收内置样例。需要 Git、Node.js 22.13+ 和 Python 3.9+。下面是 Windows PowerShell 命令。

```powershell
git clone https://github.com/liutianyu12345/dsh-pytest-memory.git
Set-Location dsh-pytest-memory/demo/acceptance
python -m venv .venv
$pythonExe = (Resolve-Path ./.venv/Scripts/python.exe).Path
& $pythonExe -m pip install pytest
$env:PYTEST_MEMORY_PYTHON = $pythonExe
$env:PYTEST_MEMORY_TEST_PYTHON = $pythonExe
node --no-warnings ../../cli.js accept
```

<details>
<summary>macOS / Linux 命令</summary>

```bash
git clone https://github.com/liutianyu12345/dsh-pytest-memory.git
cd dsh-pytest-memory/demo/acceptance
python3 -m venv .venv
./.venv/bin/python -m pip install pytest
export PYTEST_MEMORY_PYTHON="$PWD/.venv/bin/python"
export PYTEST_MEMORY_TEST_PYTHON="$PWD/.venv/bin/python"
node --no-warnings ../../cli.js accept
```

</details>

你会看到 **2 条需求、1 条业务流程和 5 项 pytest 通过**。性能项按本机实测 P95 与样例预算比较。把 [scores.py](demo/acceptance/scores.py) 中的 `score > 100` 改为 `score > 101` 后重跑同一命令，即可复现上表的验收失败。运行 `node --no-warnings ../../cli.js panel` 会生成可以离线打开的 HTML 报告。

## 在 DeepSeek Harness 中使用

在 Harness 的插件页面添加克隆后的仓库根目录。打开待验收的 Python 项目，先用 `/pyfail help` 检查命令是否可用。内置样例已包含需求清单，可以直接在 `demo/acceptance` 会话里运行 `/pyfail accept`。

| 操作 | 命令 |
| --- | --- |
| 为自己的项目创建验收清单 | `/pyfail accept init` |
| 检查占位实现、无效断言和常见安全风险 | `/pyfail accept scan` |
| 运行需求用例、业务流程、完整 pytest 和性能预算检查 | `/pyfail accept` |
| 查看上一次结论和检查依据 | `/pyfail accept show` 或 `/pyfail panel` |

可以让 DeepSeek 用 `pytest-acceptance` 技能根据**原始需求**填写 `pyfail.accept.json`。确认预期结果和预算后，再运行验收。测试失败或行为不符合需求时，报告给出**验收失败**。证据缺失、跳过用例或结果过期时，报告给出**待确认**。全部检查通过时才给出**通过**。

跨会话回归记录会保存历史失败输入。之前的真实 DeepSeek 复测中，旧测试移走后，新会话仍找回了 `-731`。补上用例并实际跑过后，插件把改名后的通过结果关联回原记录。

## 支持范围

当前支持 Python 函数、pytest 和本地 WSGI 多步流程。安全检查使用静态规则，性能检查测量本机函数调用时延。浏览器交互、外部部署和并发压测需要单独验证。

[完整使用指南](docs/usage.md) · [需求清单格式](docs/usage.md#清单格式) · [跨会话回归演示](demo/lab/README.md)
