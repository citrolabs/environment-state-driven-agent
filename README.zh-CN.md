<h1 align="center">环境状态驱动的 Agent</h1>

<p align="center">
  <strong>让环境驱动 Agent。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/architecture.md">架构</a> ·
  <a href="docs/actions.md">动作指令</a> ·
  <a href="docs/adapters.md">适配器开发</a>
</p>

在典型的工具调用式 Agent 架构里，用户指令、工具调用的返回结果和一些预先定义的事件，都是发起模型推理的 trigger。观察通常由 Agent 主动发起，比如调用工具截一张图。两次截图之间，「已保存」的提示可能已经出现又消失了。

在 ESDA 中，[环境适配器](docs/adapters.md#add-an-environment)持续跟踪环境状态，主动把相关更新推送给 Agent。环境的变化本身就可以触发下一轮决策。

**一切输入都可以被理解为环境状态的变化。** 理想状态下，Agent 的输入会从一个个离散的事件，变成由环境持续推送的一个个时间切片。每个时间切片本身就是一个完整的环境状态集合。

> **环境持续演变，Agent 持续适应。**

```text
   [1] [2] [3] …
   适配器持续采样   ──────── 状态更新 ────────▶   Agent 接收状态
         ▲                                              │
         │                                              ▼
        环境        ◀──────── 工具执行 ────────   Agent 决定行动
```

ESDA 是一个通用 Agent 框架，浏览器自动化是它的第一个应用示例。[离线体验核心循环](examples/offline.js)。

## 从准流式到原生流式

对于原生流式模型，可以直接把[完整的帧序列](#两张截图之间发生了什么)交给它，包括画面没有变化的时段。关注什么、什么时候行动、做什么操作，都由模型自己判断。

但这不太符合今天主流语言模型训练的 pattern。模型通常按轮次交互，每轮的输入在请求发出时就固定了。所以 ESDA 在工程上做了一层准流式适配。

**环境感知和模型推理是并行的。** 默认情况下，`runBrowser` 会在模型推理期间持续高频采样。浏览器适配器在本地对比帧与帧之间的变化，只把关键帧发给模型，比如画面发生明显变化后重新稳定下来的那一帧。

适配器还会判断是否需要打断当前推理。遇到页面跳转或视口尺寸变化时，[核心循环](src/core/loop.js)可以取消旧请求，用最新画面、原任务目标和有效对话历史发起新一轮推理。

## 以浏览器 Agent 为例

**从屏幕画面到键鼠动作，ESDA 的浏览器 Agent 采用端到端的交互方式。** 模型只通过截图获取页面内容，执行一组动作后，再从下一张截图判断结果。

### 为什么浏览器 Agent 选择纯视觉？

从桌面版电子表格切换到网页版，你依然知道怎么选中一片单元格。拖动鼠标，看看高亮范围是否正确就行。至于软件内部怎样表示一个单元格，操作时根本不用考虑。

在一些网页版电子表格里，每个单元格都对应 DOM 中的一个 HTML 元素。另一些应用直接把整张表画在一块画布上。桌面应用还可能用一棵原生控件树来表示界面。如果 Agent 依赖这些中间表示，每换一种，就可能要单独开发一套读取状态、执行动作的适配逻辑（harness），再专门训练模型使用它。

**屏幕是这些实现共同的交互界面。** 受 Rich Sutton 的[《苦涩的教训》](https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf)启发，我们希望用来自不同应用的画面和动作序列训练同一个模型。如果模型在一款表格软件里学会了框选单元格，换到一款从未见过的表格软件，它还能做到吗？

### 页面变化如何触发下一轮决策？

你让 Agent 下载一份报表。模型收到的截图上写着「正在生成」。它还没来得及回复，网站就自动跳转到了下载页。**这次跳转直接[触发了下一轮推理](docs/architecture.md#watching-during-inference)。** 此时 Agent 还没有执行任何操作。模型收到新截图后，就可以直接点击「下载」。

```text
                     Environment
                          │
                 持续采样、识别变化
               检查画面有效性与稳定性
                          │
                          ▼
                    主动推送状态
                          │
                          ▼
                        Agent
                          │
            ┌─────────────┼─────────────┐
            ▼             ▼             ▼
         Action         Idle          Done
            │             │
            ▼             │
        执行操作          │
            │             │
            └──────┬──────┘
                   ▼
              Environment
```

如果报表仍在生成，模型可以单独回复 `idle`。浏览器不会收到任何输入。适配器继续采样，等画面发生变化并稳定下来，或本轮采样时间用完，就把最新画面发给模型。

同一页面里的广告轮播通常不会中断推理。适配器会在点击前复核实际落点。一组动作结束后，模型会收到最新截图和执行回执，知道哪些步骤已执行、哪些被跳过。

> [!NOTE]
> **ESDA 仍处于实验性探索阶段。** 在长任务中，ESDA 会保留对话文字，但会将较早的截图移出模型上下文。Agent 可能因此遗漏只在这些截图中出现过的细节，比如前几页截图中的商品价格。遇到需要复杂推理的任务时，Agent 也可能反复尝试无效操作，或得出错误结论。
>
> 在商业生产环境中部署之前，我们还需要持续改进 Agent 保留信息和从错误中恢复的能力，并在真实场景中验证系统的可靠性与安全性。

## 快速开始

### 1. 安装依赖

安装 [Node.js](https://nodejs.org/) 22.18 或更高版本。进入包含 `package.json` 的项目根目录，运行以下命令。

```sh
npm ci --ignore-scripts
```

运行 `npm run demo`，用脚本模拟模型，观察指向 A 号装卸位的请求如何被取消，以及货车如何改派到 B。无需浏览器、API Key 或网络连接。

### 2. 配置浏览器并选择模型

> [!TIP]
> 浏览器任务需要频繁交互时，首选 **DeepSeek Flash**，其次是 **GPT-6.1 Terra**。在我们目前的 ESDA 测试中，Flash 响应最快。从发送截图到收到下一步动作，间隔越短，页面就越不容易在这期间发生变化。

要运行浏览器示例，请安装 [ego lite](https://github.com/citrolabs/ego-lite)，完成浏览器初始化，并确认在终端运行 `ego-browser skill` 能看到使用指南。

核心循环和浏览器适配器各自的运行要求及 Windows 配置方法见[平台说明](docs/platforms.md)。

**通过 Codex 使用 ChatGPT 订阅（实验性）。** 如果你已在 Codex 中[使用 ChatGPT 登录](https://learn.chatgpt.com/docs/auth)，可以跳过密钥设置。要使用 Terra，请在第 3 步的 `doctor` 和任务命令中都加上 `--provider codex --model gpt-6.1-terra`。这条通道默认使用 GPT-6.3 Astra，推理档位为 `low`。[查看配置说明](docs/platforms.md#codex-with-chatgpt-sign-in)。

**使用 API 密钥。** 复制[示例配置](config.example.json)，创建仅在本机使用的文件。如果已有 `config.local.json`，直接编辑即可。

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

用文本编辑器打开 **`config.local.json`**。选择一家服务商，把密钥粘贴到对应 `apiKey` 的双引号之间，另一家的密钥留空。

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "effort": "none",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000,
    "apiKey": ""
  },
  "codex": {
    "model": "gpt-6.3-astra",
    "effort": "auto",
    "timeoutMs": 60000
  }
}
```

- **使用 DeepSeek**，保留 `"defaultProvider": "deepseek"`，填写 `deepseek` 下的 `apiKey`。默认模型是 `deepseek-flash`。
- **使用 OpenAI**，将 `defaultProvider` 改为 `"openai"`，填写 `openai.apiKey`。要使用 Terra，请将 `openai.model` 改为 `"gpt-6.1-terra"`，`effort` 保持 `"auto"`。

保存文件即可。Git 会忽略本地配置，但密钥以明文保存，请妥善保管，别填进示例文件。

### 3. 启动第一个浏览器任务

先检查本地环境。若已配置密钥，检查程序会验证所选提供商的密钥格式。它不会启动浏览器或调用模型。也可以在正式运行任务时按提示隐藏输入密钥。

```sh
npm start -- doctor
```

下面的示例每次最多发起 20 次模型请求，重试和取消也计入上限。一次请求可以产生多个动作，任务完成即停止。

运行这一条命令就会使用刚才选好的默认模型。任务描述和测试页截图会发送给所选服务商。

```sh
npm start -- --rounds 20 --url https://example.com "只返回页面主标题的原文。"
```

终端会显示模型名称、任务编号和每轮耗时，ego lite 会打开 [example.com](https://example.com/)。任务成功时，终端会显示 **Example Domain** 和总耗时，任务标签页会自动关闭。

如果想临时指定服务商，按已填写的密钥任选一条命令。文件里的默认设置会保持不变。

**DeepSeek Flash**

```sh
npm start -- --provider deepseek --model deepseek-flash --rounds 20 --url https://example.com "只返回页面主标题的原文。"
```

**GPT-6.1 Terra (OpenAI API)**

```sh
npm start -- --provider openai --model gpt-6.1-terra --rounds 20 --url https://example.com "只返回页面主标题的原文。"
```

换成自己的任务时，修改引号里的文字，并按需替换或去掉 `--url https://example.com`。

## 一次决策，连续执行多个动作

搜索一次，通常要点击搜索框、输入文字、按下回车。OpenAI 或 DeepSeek 可以用一行 [DSL](docs/actions.md) 给出这三个动作，由 [ego lite](https://github.com/citrolabs/ego-lite) 逐步复核并执行，省去两次模型往返。

```text
click 420 96 || type 机械键盘 || press Enter
```

如果点击搜索框后打开了新标签页，剩余动作就会停止。模型会收到新截图和回执。回执里的步骤编号对应上一轮计划中的输入原文。

```text
Executed 1/3 · click 420 96
Skipped · type (step 2) || press Enter
```

模型可以据此调整下一步，避免重复点击。任务完成时用 `done` 返回答案，需要用户接手时用 `ask` 暂停。连续按两次[导航键](docs/actions.md#navigation-keys)后，ESDA 会把新截图发给模型，让它决定是否按第三次。

- **页面身份。** 导航、标签页切换或视口变化可以让推理中的决策失效。取消的轮次不进对话历史。
- **动态区域。** 本地通过帧间比对识别视频等持续变化的区域。点击前单独复核当前页面和落点附近的画面。
- **坐标映射。** 模型收到的截图上有一个粉色鼠标和四个青色十字。每个十字旁都标有中心点的坐标。程序只缩放截图副本，再把坐标映射回原始视口。
- **历史管理。** 保留所有有效文字记录。截图累积到 25 个有效轮次时，整批移除最早 15 轮，下一次请求携带最近 10 轮和当前画面。

[动作指令](docs/actions.md)介绍了滚动、拖拽、文字输入，以及适配器在执行每一步操作前会检查什么。[Chrome](src/environments/chrome/README.md) 目前只预留了适配器位置。

## 两张截图之间，发生了什么？

假设模型收到的两张截图里，按钮都写着「保存」。两次截图之间，按钮经历了 **保存 → 保存中 → 已保存 → 保存**。执行回执能确认点击已经发出。只有中间那几帧记录了保存成功的提示。

如果您自行部署 ESDA，可以开发本地录制模块，在筛选关键帧之前保留每一帧采样画面，再将画面、模型决策、实际执行的键鼠操作和执行反馈[对齐到同一条时间轴](docs/architecture.md#from-keyframes-to-streaming-observations)。

这样的多模态时序数据可以用来训练**原生流式 GUI 模型**。在这个例子里，模型可以学会在「保存中」时暂不操作，识别一闪而过的「已保存」，并在按钮恢复原样后避免重复提交。

内置的 `--replay` 仅保存选定的截图、模型回复、执行复核和耗时，供排查问题使用。完整帧序列的录制和训练数据导出需要您自行实现。

## 进阶配置

| 服务商                                                | 默认模型                                                                       | 认证方式           | 关闭思考的请求参数                                                                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DeepSeek                                              | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                              |
| OpenAI                                                | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `OPENAI_API_KEY`   | [Responses 使用 `reasoning.effort = "low"`，Chat Completions 使用 `reasoning_effort = "low"`](https://developers.openai.com/api/docs/guides/reasoning) |
| [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) | `gpt-6.3-astra`                                                                | ChatGPT 登录       | `low`                                                                                                                                                  |

- CLI 从 ESDA 安装目录读取 `config.local.json`，也可以用 `--config PATH` 指定其他配置文件。
- 密钥优先读取所选服务商的环境变量，其次读取本地文件。两处都没填时，终端会提示隐藏输入。
- 可按服务商配置 `model`、`effort`、`timeoutMs`，或通过 `--model`、`--effort`、`--timeout-ms` 临时指定。`auto` 会为 Astra 选择 `low`，为 Terra 选择 `none`。单次请求默认限时 60 秒，超时后最多重试两次，每次都会重新获取画面。
- OpenAI 默认使用 Responses。加上 `--api chat` 可切换到 Chat Completions。使用 `--provider openai --api chat --base-url https://your-host.example/v1` 时，请确认服务可信。它会收到密钥、任务和截图。

## 运行中插话或换任务

在 macOS 或 Linux 上另开一个终端，把 `SESSION_ID` 换成启动时打印的编号。第一条命令追加要求，第二条替换目标并清空模型对话历史。

```sh
npm start -- --steer SESSION_ID "把步长调小一点。"
npm start -- --steer SESSION_ID --replace "停止移动，描述现在的画面。"
```

ESDA 会取消还在推理的旧请求，在每次浏览器输入前检查新指令。已派发的动作无法撤回，任务预算继续累计。[语音客户端](docs/adapters.md#send-live-instructions)可以通过 `onReady` 或 `sendMessage` 传入最终确认的文本。

## 暂停、恢复与回放

```sh
npm start -- --keep --replay --rounds 20 "查看 example.com 的主标题"
```

仅在任务暂停后运行恢复命令。沿用同一提供商、接口和模型，把 `SESSION_ID` 换成终端打印的编号。

```sh
npm start -- --resume SESSION_ID --keep --replay "我已处理完手动步骤"
```

恢复即明确将控制权交回智能体。如果上次输入的结果未知，请先核实页面，再使用 `--verified`。

| 参数               | 用途                                           |
| ------------------ | ---------------------------------------------- |
| `--keep`           | 成功后保留结果页                               |
| `--replay`         | 保存离线回放，包括模型图、完整回复、复核和耗时 |
| `--single`         | 每轮仅允许一个动作                             |
| `--no-watch`       | 关闭推理期间的浏览器采样，保留输入前的复核     |
| `--rounds N`       | 缩短本次运行的请求次数上限                     |
| `--inline-images`  | DeepSeek 使用内联图片                          |
| `--directory PATH` | 修改本地任务目录，默认 `~/.esda`               |
| `--help`           | 查看全部命令行选项                             |

每个任务最多请求 500 轮、派发 1,250 次输入、自动运行 30 分钟。恢复时继续累计，取消和重试也计入请求次数。即使手动接管、取消任务或运行出错，终端也会汇总累计运行时间、已确认的输入次数、Token 用量、缓存命中率和 DeepSeek Flash 预估费用，并标明有多少次请求提供了用量和计费明细。

## JavaScript SDK

```js
import { deepseek, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: '告诉我页面标题',
  url: 'https://example.com',
  model: deepseek({ apiKey: process.env.DEEPSEEK_API_KEY }),
  rounds: 20,
});
console.log(result.status, result.message);
```

SDK 使用调用方传入的参数，不会自动读取 CLI 配置。每个任务创建一个新的模型适配器。可用 `openai` 替换 `deepseek`，也可以通过 `runAgent` 接入自己的环境。

## 数据与安全

模型提供商会收到任务、执行历史和截图。OpenAI 使用内联 WebP。DeepSeek 默认复用临时文件，设置一小时过期，退出时尝试删除。本地恢复内容明文保存，成功后清理。回放会继续保留完整截图、文字和无效回复，请妥善保管。

## 离线示例与开发

[离线示例](examples/offline.js)最后输出 `3 requests · 1 input`。第一次请求被取消，第二次把货车派往 B 号装卸位，第三次确认结果。

```sh
npm run demo
```

使用 `npm run check` 执行完整的离线检查。使用 `npm run test:ego` 在本机浏览器访问本地测试页，无需模型密钥。

[路线图](docs/roadmap.md) · [基准测试计划](docs/benchmarks.md) · [更新记录](CHANGELOG.md)

[贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [MIT 许可证](LICENSE)
