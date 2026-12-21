# 回归簿 · Pytest Memory 0.3.0

在 DeepSeek Harness 中，给同一项目的不同会话共用一份失败用例记录。比如上周发现分数 `-7` 应该归零，今天重写评分函数时，新会话可以找到原来的断言，按新接口补测负数和上限。

**先体验**　[查看交付验收样例](demo/acceptance/pyfail.accept.json)　·　[打开双会话样例](demo/lab/README.md)　·　[查看插件入口](index.js)

## 安装

已在 Windows 的 DeepSeek Harness `0.3.0-rc.2` 验证。插件无运行时 npm 依赖。静态分析需要 Python 3.9 或更高版本，跑项目测试时还需要在相应解释器里装好 pytest。

1. 在 Harness 的「插件」页选择「添加插件」或「安装第三方插件」。
2. 填入解压后包含 `package.json` 和 `cordis.patch.yml` 的目录绝对路径。当前开发目录为 `G:\test_plugin`。也可以使用已打包的 `dsh-pytest-memory-0.3.0.tgz`。
3. 安装后选择「立即启用」。打开一个本地 Python 项目，在会话输入 `/pyfail help` 检查命令是否可用。

使用 Web 版 CLI 时，可在插件根目录的 PowerShell 中执行下列命令。请按自己的配置名称选择 profile。

```powershell
dsh plugin --profile web add "link:$($PWD.Path)"
```

插件沿用 Harness 的 [工具和系统提示扩展接口](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cookbook/extension-cookbook.md)，安装入口可见 [Harness 插件管理说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plugin-manager/README.zh.md)。

## 交付验收

在 Harness 中将 [demo/acceptance](demo/acceptance) 作为项目根目录，输入 `/pyfail accept`，再用 `/pyfail panel` 展开需求和每一步的证据。这个样例包含两条需求、一个批量录入流程和一项性能预算。可以在副本中把 `scores.py` 里的 `score > 100` 改为 `score > 101` 再验收。原有 5 项 pytest 仍会通过，独立的“拒绝 101 分”用例会阻止交付。

### 在自己的 Python 项目使用

1. 在项目根目录执行 `/pyfail accept init`，创建空的 `pyfail.accept.json`。已存在的文件会保留。需求清单可随项目保存在版本库。
2. 将原始需求交给 DeepSeek，使用下方提示整理清单。逐条确认输入、预期、异常类型和耗时预算。只写入适用于测试环境的样例数据。
3. 使用 `/pyfail accept scan` 静态检查。确认当前环境可以运行项目测试和业务接口后，再输入 `/pyfail accept`。项目函数可能写文件或访问它配置的服务，应使用测试数据和测试环境。
4. 用 `/pyfail accept show` 或 `/pyfail panel` 查看证据。其他会话可以用 `pytest_review` 的 `acceptance` 查询同一项目最近的报告。

> 请用 pytest-acceptance 技能，根据我提供的原始需求填写 pyfail.accept.json。给每条需求写独立的边界或异常用例，至少设计一条从输入到最终结果的业务流程。只用已确认的性能预算，列出需要我补充的条件。请保留已有的验收标准。

命令行支持同样的操作。以下命令从待验收的项目根目录调用，`--json` 适合接入 CI。

```powershell
node G:\test_plugin\cli.js accept init
node G:\test_plugin\cli.js accept scan
node G:\test_plugin\cli.js accept --json
node G:\test_plugin\cli.js accept show
node G:\test_plugin\cli.js panel
```

### 如何判定

| 结论 | CLI 退出码 | 条件 |
| --- | --- | --- |
| 通过 | 0 | pytest 有效通过，需求、历史用例、业务流程和性能预算都有通过证据，静态检查无待复核项 |
| 验收失败 | 1 | 测试或收集失败、独立预期不符、业务步骤失败、性能超预算、语法错误或显式禁用受检 HTTP 客户端的 TLS 校验 |
| 待确认 | 2 | 缺少清单、独立用例、流程或性能项，存在跳过、漏测、静态疑点，或运行未完成、证据已过期 |

存在阻塞问题时优先判定失败。检查依据取自本轮结果。旧的覆盖率、变异率只用于定位漏测点，面板对两者分别保留最近一次测量。最近验收保存在项目专属的本地数据库中，包括需求和步骤名称、测试标识、位置及结论。重新查看时会复核已扫描的代码、测试及常用配置摘要。源码变化或后续出现失败会使通过报告过期。环境、外部服务或数据变化后需要重新运行。

### 清单格式

参考 [完整 JSON 样例](demo/acceptance/pyfail.accept.json)。顶层 `version` 取 1，`requirements` 为需求列表，`performance` 为性能项列表。

- 每条需求有唯一的 `id` 和一行 `title`。可用 `tests` 绑定完整 pytest 节点，例如 `test_scores.py::test_invalid`。每条需求还需要独立的 `cases` 或 `flows` 作为业务依据。
- `cases` 中的每项使用 `call` 指向项目根目录或 src 下的公开 Python 函数，如 `scores:normalize_score`。可附 `name`、`args`、`kwargs`。用 `equals` 验证 JSON 值，或用 `raises` 验证准确异常类名。支持同步函数和协程函数。
- `flows` 中每项包含 `name` 和至少两个 `steps`。同一流程在一个新 Python 进程中按顺序执行。可用 `"save": "batch"` 保存结果，并通过 `{"$ref":"batch.scores"}` 引用字段或列表下标。首个失败步骤之后的步骤标记为未执行。
- 本地 WSGI 接口可以直接作为流程步骤。例如 `{"wsgi":"service:app","method":"POST","path":"/records","json":{"id":4},"status":201}` 之后接 `{"wsgi":"service:app","method":"GET","path":"/records/4","status":200,"equals":{"id":4}}`。请求通过进程内 WSGI 接口调用，支持 JSON 和 1 MiB 以内的响应。浏览器交互、外部部署和自动登录会话需另行验证。
- `performance` 含 `name`、`call`、`args`、可选的 `kwargs`、`equals` 和 `maxMs`。只选择适合重复执行的函数。预热 1 次后实测 20 次，每次都校验返回值，取排序后的第 19 个值为 P95，按毫秒判断。该预算针对本机单次调用，协程包含事件循环开销。

### 范围与限制

- 交付验收按 pytest 的发现规则运行整个项目，保留 `testpaths` 等收集规则，沿用插件的隔离解释器和清空 addopts 的设置。跳过、未选中、非严格 XPASS、缺少记录或未复验的历史用例都需要跟进。
- 静态扫描用 AST 和注释定位空实现、固定返回、模拟值、吞异常、恒真断言及待办标记，也检查硬编码凭据、动态执行、反序列化、命令调用、动态 SQL 和 TLS 校验等风险点。启发式结果需要结合上下文判断。报告只列规则、文件和行号等定位信息，不输出匹配到的凭据值。
- 扫描跳过隐藏目录、链接、常用依赖和构建目录。扫描上限为 2,000 个文件、24 MiB 总量、每个文件 512 KiB。清单最多 128 KiB，最多 60 条需求、120 个独立任务。完整 pytest 限时 60 秒，单项用例或流程限时 15 秒，全部独立任务合计限时 90 秒。

## 回归与质量检查

在项目根目录开一个会话。先用 `/pyfail plan` 确认选测范围，再用 `/pyfail run` 执行，最后用 `/pyfail panel` 查看结果。升级会沿用 0.1 的本地失败记录。

| 功能 | 会话命令 | 使用方式 |
| --- | --- | --- |
| 增量选测 | `/pyfail plan`、`/pyfail run` | 从 Git 相对 HEAD 的暂存、未暂存、新增文件与会话改动中找出受影响的测试，显示导入链或回退原因。plan 只预览。 |
| 覆盖率分析 | `/pyfail cover scores.py` | 执行相关测试，显示漏测行、条件分支和未调用函数。接着用 `/pyfail draft scores.py` 生成补测草稿。 |
| 历史预警 | `/pyfail warn scores.py` | 结合函数名、历史异常位置及相似操作提示风险。修改实现文件后也会提醒当前 AI 查看。 |
| 变异测试 | `/pyfail mutate scores.py` | 先验证未改动副本，再逐个改变比较或算术运算符。列出测试未能识别的变异和边界建议。 |
| 失败诊断 | `/pyfail diagnose` | 根据收集、准备、执行或清理阶段和异常位置，给出环境、测试、实现或断言方面的排查建议。可追加用例名筛选。 |
| 可视化面板 | `/pyfail panel` | 查看运行趋势、修复数、覆盖率、变异检测率和失败细节。标签页可切换、搜索、筛选和展开。每次生成一份快照，复测后重新输入命令。 |

`run` 和 `cover` 都执行 pytest 并测量当前选测范围，支持追加实现文件路径。`mutate` 必须指定实现文件。**仅在可信项目中使用这些执行命令**。它们按用户的显式斜杠命令启动本地 Python，可能运行项目 fixture、插件和依赖。临时副本防止改写原代码，无法隔离项目代码的网络、数据库或绝对路径访问。没有自动安装依赖、自动修改工作区或后台执行测试的步骤。

### 新功能演示

```powershell
npm run demo:quality
```

脚本在临时评分项目中复现三个失败，再分步修复并测量四个变异。它会将首次快照写入 `dist/pytest-memory-report.html`，可离线打开。此时 6 个测试全部通过，但仍有两个变异没有被识别。通过“变异记录 → 仅看未识别”查看 0 和 90 两个漏测边界。脚本核对这两个边界的评分规则后，在临时项目写入补测草稿并复测。第二份快照在 `dist/pytest-memory-after.html`。

在实际 Python 项目中也可以独立使用 CLI。以下命令在项目根目录执行，最后一条导出带时间戳的独立 HTML 文件。命令行与 Harness 只要工作目录和存储目录一致即可共享结果。

```powershell
node G:\test_plugin\cli.js plan
node G:\test_plugin\cli.js cover scores.py
node G:\test_plugin\cli.js mutate scores.py
node G:\test_plugin\cli.js draft scores.py
node G:\test_plugin\cli.js panel scores.py
```

## 在项目里使用

**第一次会话**　让 AI 在前台运行 `python -m pytest -v`。出现失败时，输入 `/pyfail` 查看记录。可以继续修复，也可以关闭会话。

**下一次会话**　打开同一工作目录。修改 Python 实现文件后，插件会提醒 AI 根据相关旧失败补测。可以直接发送以下请求。

> 根据这次修改和项目里以前失败过的用例，调用 pytest_generate 补齐回归测试。沿用已有 fixture 和导入习惯，运行相关 pytest，告诉我哪些旧问题已经通过。

**只想看结果时**　斜杠命令在本地执行，无需请求模型。

| 输入 | 结果 |
| --- | --- |
| `/pyfail` | 列出历史、最近状态、失败次数和其他会话标记 |
| `/pyfail clip` | 按用例名、异常、函数或编号筛选 |
| `/pyfail draft` | 预览本会话最近修改的 Python 文件对应的测试草稿 |
| `/pyfail draft src/metrics.py::clip` | 预览指定函数，省略 `::clip` 可查看整个文件 |
| `/pyfail import` | 导入项目根目录 `.pytest_cache/v/cache/lastfailed`，重复导入不会增加计数或重开已通过的记录 |
| `/pyfail forget <编号>` | 删除这个项目的一条记录，用 `/pyfail` 返回的十位编号替换占位符 |

## 回归测试从哪里来

- **历史证据**。监听 Harness 中的 `bash`、`pwsh` 和 `terminal_send` 前台工具结果。以 pytest 的用例标识（包含类和参数）去重。同一次运行里进度行与摘要只算一次。失败后再次通过仍保留历史，只有出现对应的 `PASSED` 才更新状态。只显示“全部通过”的简略汇总无法确认某个具体用例。
- **当前改动**。从 `edit`、`write`、`apply_patch` 或 `str_replace_editor` 成功返回的文件路径和变更行中选取实现文件。通过命令行或外部编辑器修改时，可显式指定文件。按断言调用、用例名和模块名匹配历史，跨文件重名可能需要人工判断。
- **本地草稿**。在隔离的 Python 子进程中解析 AST，不导入项目。简单的数字、布尔值或 `None` 等值断言可还原输入和预期。公开同步函数也可从文档示例、简单参数检查和异常分支得到候选用例。如果同一输入有冲突预期，草稿会标注并跳过。由实现推断的预期必须和需求核对。
- **测量反馈**。只使用与当前文件摘要匹配的行号和变异位置。对于简单的单参数数值判断，静态分析会尝试补齐等号和相邻两侧，例如 `age >= 18` 中的 17、18、19。优先使用历史及文档依据。复杂逻辑保留建议，由当前 AI 完成。源码发生变化时需要重新测量。
- **当前模型补全**。`pytest_recall` 查询历史，`pytest_plan` 分析影响范围，`pytest_review` 查询风险、诊断和已有结果，`pytest_generate` 提供目标函数、相关失败、草稿和依据。技能 `pytest-regression` 引导当前 AI 检查项目约定、补全类方法、异步调用和 fixture 等复杂场景。这四个模型工具均不执行项目测试，AI 通过 Harness 自有文件和命令工具写入并运行，受当前会话权限控制。
- **核验原始断言**。`pytest_generate` 给出本次要保留的原始参数和预期，测试运行后用 `pytest_review` 的 `regression` 查询逐条证据。只测同类输入、尚未运行或跳过的用例会保持未验证。
- **跟踪改名的测试**。失败断言支持 `subject.func(-7) == 0` 等模块前缀。插件能确认实现文件、函数、参数和预期时，会把通过的新用例关联到原记录，原记录仍保留历史标识。`/pyfail` 和面板会显示验证该记录的实际用例。

## 如何理解报告

- 增量分析沿 Python 静态导入关系反向查找，包含跨模块依赖、同名测试和关联的历史失败。遇到配置变化、删除、解析不完整或关联不足时，回退到全量范围。默认识别 `test_*.py`、`*_test.py` 和样例使用的 `check_*.py`。动态导入和自定义收集规则可能漏选，发布前应使用项目原有完整测试流程。最多扫描 2,000 个 Python 文件和约 24 MiB 源码，每次测量最多 80 个实现文件。
- 覆盖率使用当前 CPython 的字节码行号、实际进入的函数和条件跳转的两条路径。Python 3.12+ 优先使用 [sys.monitoring](https://docs.python.org/3.13/library/sys.monitoring.html)，旧版本回退到跟踪接口。不同版本的字节码及代码优化会影响计数。当前度量不合并子进程，分支覆盖率不等同于业务场景覆盖率。
- 变异检测率是让测试明确失败的变异数除以有效变异数。单次最多选择 6 个简单运算符。每个变异使用独立副本，排除隐藏文件、虚拟环境、链接、缓存和部分密钥文件。上限 5,000 个文件或 96 MiB，单次 pytest 进程最多 60 秒。基线失败时停止，收集范围变化或环境异常不算成功识别。副本中的失败不会写入真实失败历史。未识别可能意味着断言不足，也可能是等价变异。
- 诊断和预警属于启发式判断。比如 `ZeroDivisionError` 与新代码中的除法匹配，会提示检查零分母，即使代码已包含防护也可能触发。仅有断言不符时需要用户需求或独立样例确认预期。
- 面板展示最近 16 次运行和最多 100 条失败记忆。控制台解析只显示部分观测，结构化运行会保留至多 2,000 个节点结果。历史统计最多保存 60 次，分别留存最近一次覆盖率与变异快照。命令输出和导出的 HTML 可能含有文件名和测试名，分享前请先检查。

## 数据范围和限制

- 以 Harness 会话工作目录的规范化绝对路径区分项目。进入另一个子目录或工作树会得到独立记录。建议每次在同一项目根目录开始。
- 记录写在 `<DSH_HOME>/data/pytest-memory/<目录摘要>.sqlite`，默认主目录为 `~/.dsh`。每个项目最多保留 2,000 条。可用 `PYTEST_MEMORY_HOME` 指定独立存储目录。插件不扫描旧聊天。安装前的记录只能从现有 pytest 缓存导入，缓存通常仅有上一次未通过的用例名。
- 保存用例标识、失败类型、可恢复的简单断言、时间、次数、状态及会话标识摘要。不会把完整控制台或源码存入插件数据库。数据库未加密，参数化名称会遮盖部分明显敏感值，仍请避免把秘密作为测试 ID。AI 调用工具时结果会进入当前模型上下文，Harness 自身的会话日志另行保留。
- 每次只解析输出末尾的 512 Ki 个字符，最多 500 条结果，优先保留失败。日志截断、自定义报告器、远程执行、后台任务和外部终端可能遗漏。可在项目内用 `python -m pytest -v` 前台复测。`/pyfail import` 只新增记录。
- 改名关联与断言核验目前支持通过静态导入调用的单条字面量断言，以及使用 pytest 默认编号的简单参数化用例。自定义收集或 fixture、动态参数、复杂测试体和旧记录缺少实现来源时，需要复测原用例或人工核对。已有 SQLite 数据库升级时自动补表。
- 文件限项目内的普通 Python 实现文件，单文件最多 192 KiB。每次最多展示 12 条相关历史和 16 个草稿用例。若没有可靠断言，会保留上下文供 AI 继续生成。自动提醒和最终写入取决于当前模型及会话权限。
- 静态分析优先使用 `PYTEST_MEMORY_PYTHON`，其次查找 Harness 自带 Python 和系统 PATH。执行测试时优先使用 `PYTEST_MEMORY_TEST_PYTHON` 指定的绝对路径，再检查项目 `.venv`、已激活环境和 PATH 上 pytest 所在环境。测试进程使用 `-I -B`，显式添加项目根目录及 src，忽略 addopts、PYTHONPATH 和用户级 site-packages，特殊环境可能需要单独配置。更改环境变量后重启 Harness。

## 开发与验证

源码开发使用 Node.js 22.13+。在项目根目录运行下列命令。

```powershell
npm run demo
npm run demo:quality
npm test
npm ci --ignore-scripts
npm run test:harness
```

- `npm run demo` 创建临时项目，在两个独立进程里模拟 Harness 工具事件，运行真实 pytest。第一次记录失败，第二次修改源码、生成草稿，并在旧版和修复版各跑一次。预期旧版 4 条新测试中 3 条失败，修复后 4 条新测试和原有 1 条全部通过。这个有意保留旧输入的演示用于验证记忆，日常补测应复用已有用例。
- `npm test` 覆盖解析、去重、隔离、缓存、状态变更、静态生成和路径限制。`npm run test:harness` 使用官方 Cordis、工具注册表、提示组装、命令与技能模块，在模拟的工作目录和工具返回值上验证注册、调用和卸载。开发依赖仅用于这项集成测试。
- 如果终端找不到 pytest，可在 PowerShell 设置 `$env:PYTEST_MEMORY_TEST_PYTHON = (Get-Command python.exe).Source`，确保指向已安装 pytest 的解释器。自动演示和 [可手动打开的实验目录](demo/lab) 各自独立。
