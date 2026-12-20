<h1 align="center">环境状态驱动的 Agent</h1>

<p align="center">
  <strong>如果环境本身就能触发下一轮推理呢？</strong>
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

**ESDA 是一个由环境状态驱动的通用 Agent 框架。** 浏览器自动化是它的第一个应用示例。

在传统的 Agent 循环中，下一轮推理通常由用户指令或工具调用结果触发。在 ESDA 中，Agent 可以在模型推理期间持续观察环境。**即使上一次回答还没返回，环境状态的变化本身也能触发下一轮推理。**

> **用户定义目标，环境驱动决策，模型决定行动，工具负责执行。**

```text
 … [1] [2] [3] …
   持续观察状态   ━━━━━━ 环境发生变化 ━━━━━━━▶     模型决策
        ▲                                             ┃
        ┃                                             ┃
        ┃                                             ▼
   更新后的状态   ◀━━━━━━━━ 操作结果 ━━━━━━━━━     工具执行
```

`runAgent` 将模型和[环境适配器](docs/adapters.md#add-an-environment)接入同一个[核心循环](src/core/loop.js)。环境适配器定义 Agent 能观察什么、哪些变化值得重新决策，以及如何校验和执行动作。观察结果可以是文字、图像，或两者的组合。[离线示例](examples/offline.js)中，模型还在考虑把货车派往 A 号装卸位，另一辆车就占用了它。这个变化直接触发新一轮决策，最终只派车一次。

## 以浏览器 Agent 为例

`runBrowser` 把同一套循环用在浏览器上，Agent 仅凭截图判断如何操作。如果模型还在判断该点哪里，页面却已经跳转，ESDA 就会取消旧请求，把新截图连同原来的任务目标和对话历史发给模型，[不用等旧答案返回](docs/architecture.md#watching-during-inference)。

页面跳转可以中断推理。同一页面内的一般像素变化，则留到输入前结合具体目标做校验。

工具回执仍然重要。一组动作执行后，模型会看到哪些步骤已经执行、屏幕变成了什么样，再决定继续还是结束。

如有需要，您可以自行部署 ESDA，并开发本地录制模块，将画面与键鼠操作按时间对齐，生成[用于训练原生流式 GUI 模型的多模态时序数据](#两张截图之间发生了什么)。

> [!NOTE]
> **ESDA 仍处于实验性探索阶段。** 在长任务中，ESDA 会保留对话文字，但会将较早的截图移出模型上下文。Agent 可能因此遗漏只在这些截图中出现过的细节，比如几页之前看到的商品价格。遇到需要复杂推理的任务时，Agent 也可能反复尝试无效操作，或得出错误结论。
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

要运行浏览器示例，请安装 [ego lite](https://github.com/citrolabs/ego-lite)，完成浏览器初始化，并确认在终端运行 `ego-browser skill` 能看到使用指南。

核心循环和浏览器适配器各自的运行要求及 Windows 配置方法见[平台说明](docs/platforms.md)。

复制[示例配置](config.example.json)，创建仅在本机使用的文件。如果已有 `config.local.json`，直接编辑即可。

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

用文本编辑器打开 **`config.local.json`**。选择一家服务商，把密钥粘贴到对应 `apiKey` 的双引号之间，另一家的密钥留空。

```json
{
  "defaultProvider": "deepseek",
  "deepseek": {
    "model": "deepseek-flash",
    "apiKey": ""
  },
  "openai": {
    "model": "gpt-6.1-terra",
    "apiKey": ""
  }
}
```

- **使用 DeepSeek**，保留 `"defaultProvider": "deepseek"`，填写 `deepseek` 下的 `apiKey`。默认模型是 `deepseek-flash`。
- **使用 OpenAI**，改为 `"defaultProvider": "openai"`，填写 `openai` 下的 `apiKey`。默认模型是 `gpt-6.1-terra`。

保存文件即可。两个适配器都会显式请求关闭思考模式。Git 会忽略本地配置，但密钥以明文保存，请妥善保管，别填进示例文件。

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

**DeepSeek**

```sh
npm start -- --provider deepseek --rounds 20 --url https://example.com "只返回页面主标题的原文。"
```

**OpenAI**

```sh
npm start -- --provider openai --rounds 20 --url https://example.com "只返回页面主标题的原文。"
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

模型可以据此继续操作，避免重复点击。任务完成时用 `done` 返回答案，需要用户接手时用 `ask` 暂停。[导航键](docs/actions.md#navigation-keys)最多连续按两次，第三次按键前需要模型看新图再决定。

- **页面身份。** 导航、标签页切换或视口变化可以让推理中的决策失效。取消的轮次不进对话历史。
- **动态区域。** 本地通过帧间比对识别视频等持续变化的区域。点击前单独复核当前页面和落点附近的画面。
- **坐标映射。** 每张模型图都有粉色鼠标和坐标标记。程序只缩放截图副本，再把坐标映射回原始视口。
- **历史管理。** 保留所有有效文字记录。截图累积到 25 个有效轮次时，整批移除最早 15 轮，下一次请求携带最近 10 轮和当前画面。

[动作指令](docs/actions.md)介绍了滚动、拖拽、文字输入与中途截图。[Chrome](src/environments/chrome/README.md) 目前只预留了适配器位置。

## 两张截图之间，发生了什么？

前后两张截图里，按钮都写着「保存」。只有中间几帧，按钮短暂地显示了「已保存」。正是这几帧告诉 Agent，第一次点击已经生效。

您可以让自己的录制模块在筛选关键帧之前保存完整的画面序列。将画面和操作记录[对齐到同一条时间轴](docs/architecture.md#from-keyframes-to-streaming-observations)，就能看出模型提出了哪些动作、浏览器实际收到了哪些操作，以及画面随后发生了什么变化。**原生流式 GUI 模型**可以从这些序列中学习何时行动、何时等待，以及如何判断操作是否生效。

内置的 `--replay` 仅保存选定的截图、模型回复、执行复核和耗时，供排查问题使用。完整帧序列的录制和训练数据导出需要您自行实现。

## 进阶配置

| 服务商   | 默认模型                                                                       | 环境变量           | 关闭思考的请求参数                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DeepSeek | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                                |
| OpenAI   | [`gpt-6.1-terra`](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | `OPENAI_API_KEY`   | [Responses 使用 `reasoning.effort = "none"`，Chat Completions 使用 `reasoning_effort = "none"`](https://developers.openai.com/api/docs/guides/reasoning) |

- CLI 从 ESDA 安装目录读取 `config.local.json`，也可以用 `--config PATH` 指定其他配置文件。
- 密钥优先读取所选服务商的环境变量，其次读取本地文件。两处都没填时，终端会提示隐藏输入。
- 修改服务商下的 `model` 可以更换模型。临时切换可用 `--model ID`。请选择支持图片输入和上表参数的模型。若接口拒绝关闭思考，ESDA 不会改为开启思考后重试。
- OpenAI 默认使用 Responses。加上 `--api chat` 可切换到 Chat Completions。使用 `--provider openai --api chat --base-url https://your-host.example/v1` 时，请确认服务可信。它会收到密钥、任务和截图。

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
| `--rounds N`       | 缩短本次运行的请求次数上限                     |
| `--inline-images`  | DeepSeek 使用内联图片                          |
| `--directory PATH` | 修改本地任务目录，默认 `~/.esda`               |
| `--help`           | 查看全部选项                                   |

每个任务最多请求 500 轮、派发 1,250 次输入、自动运行 30 分钟。恢复时继续累计，取消和重试也计入请求次数。终端报告耗时、Token 和可用的缓存数据。DeepSeek Flash 有足够明细时会显示预估费用。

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
