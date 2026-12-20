<h1 align="center">환경 상태에 따라 동작하는 에이전트</h1>

<p align="center">
  <strong>환경의 변화가 에이전트를 움직입니다.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <strong>한국어</strong> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.fr.md">Français</a>
</p>

<p align="center">
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="docs/architecture.md">아키텍처</a> ·
  <a href="docs/actions.md">동작 목록</a> ·
  <a href="docs/adapters.md">어댑터</a>
</p>

일반적인 도구 호출 기반 에이전트에서는 사용자 지시나 도구 실행 결과, 미리 정의한 이벤트를 계기로 모델이 추론을 시작합니다. 환경 관찰은 보통 에이전트가 직접 시작합니다. 예를 들어 현재 화면을 확인하기 위해 도구를 호출해 스크린샷을 찍습니다.

ESDA의 [환경 어댑터](docs/adapters.md#add-an-environment)는 환경 상태를 계속 추적하고 에이전트의 요청을 기다리지 않고도 필요한 업데이트를 전달합니다. 환경 변화만으로 다음 추론이 시작될 수 있습니다.

**모든 입력을 환경 상태의 변화로 볼 수 있습니다.** 우리가 지향하는 방식은 개별 이벤트를 받는 데서 나아가 환경이 짧은 시간 단위로 에이전트에 상태를 계속 보내는 것입니다. 이벤트가 발생하지 않은 순간에도 각 시간 단위의 입력에는 그 시점에 관측할 수 있는 환경 상태 전체가 담깁니다.

> **환경은 계속 변하고 에이전트는 그 변화에 적응합니다.**

```text
   [1] [2] [3] …
 어댑터가 상태 감지 ───── 상태 업데이트 ──────▶   에이전트가 수신
         ▲                                               │
         │                                               ▼
        환경        ◀────── 도구가 실행 ─────── 에이전트가 행동 결정
```

ESDA는 범용 에이전트 프레임워크입니다. 첫 번째 활용 사례는 브라우저 자동화입니다. [오프라인에서 핵심 루프 실행하기](examples/offline.js)

## 준스트리밍에서 네이티브 스트리밍으로

네이티브 스트리밍 모델이라면 변화가 없는 구간까지 포함해 [모든 프레임을 순서대로](#두-스크린샷-사이에-무슨-일이-있었을까요) 받을 수 있습니다. 무엇에 주목하고 언제 어떤 행동을 할지 모델 스스로 판단하도록 하는 것이 목표입니다.

현재 주로 쓰이는 언어 모델은 대개 턴마다 고정된 입력에 응답하는 방식으로 상호작용을 학습합니다. ESDA는 준스트리밍을 통해 연속된 입력을 이런 상호작용 방식에 맞춥니다.

**환경 감지와 모델 추론은 병렬로 진행됩니다.** `runBrowser`에서는 모델이 추론하는 동안에도 브라우저 어댑터가 짧은 간격으로 화면을 캡처해 로컬에서 프레임을 비교합니다. 화면이 크게 변한 뒤 다시 안정된 시점의 이미지처럼 선별된 키프레임만 모델에 보냅니다.

어댑터는 진행 중인 추론을 중단할지도 판단합니다. 페이지가 전환되거나 화면 표시 영역의 크기가 바뀌면 [핵심 루프](src/core/loop.js)가 기존 요청을 취소하고 최신 화면과 원래 목표, 대화 기록을 담아 새 요청을 보낼 수 있습니다.

## 브라우저 에이전트

**ESDA의 브라우저 에이전트는 화면 이미지에서 마우스와 키보드 동작까지 엔드투엔드 방식으로 처리합니다.** 모델은 스크린샷으로만 페이지 내용을 파악하고, 일련의 동작을 실행한 결과를 다음 스크린샷에서 확인합니다.

### 시각 정보만 사용하는 이유

사용자가 ‘저장’을 클릭할 때 버튼이 HTML 요소인지, Canvas에 그린 도형인지, 데스크톱 앱의 기본 컨트롤인지 알 필요는 없습니다. 에이전트도 마찬가지입니다.

DOM은 UI를 나타내는 여러 중간 표현 중 하나입니다. 모든 GUI는 결국 이미지로 렌더링됩니다. ESDA의 브라우저 에이전트는 화면을 보고 조작하므로 중간 표현마다 별도의 분석 규칙을 만들 필요가 없습니다. 이는 Rich Sutton이 [The Bitter Lesson](https://www.cs.utexas.edu/~eunsol/courses/data/bitter_lesson.pdf)에서 강조한 범용적인 접근법과도 맞닿아 있습니다.

### 브라우저에서 핵심 루프가 작동하는 방식

에이전트에게 보고서 다운로드를 요청했다고 가정해 보세요. 화면에는 ‘생성 중’이 표시됩니다. 모델이 다음 행동을 정하는 동안 사이트가 자동으로 다운로드 페이지로 이동합니다. **이 페이지 전환만으로 [다음 추론이 시작됩니다](docs/architecture.md#watching-during-inference).** 에이전트가 아직 아무 입력도 보내지 않은 상태에서 모델은 새 화면을 받아 ‘다운로드’를 클릭할 수 있습니다.

```text
                     Environment
                          │
           화면을 계속 수집하고 변화 감지
             화면의 유효성과 안정성 확인
                          │
                          ▼
                    새 상태 전송
                          │
                          ▼
                        Agent
                          │
            ┌─────────────┼─────────────┐
            ▼             ▼             ▼
         Action         Idle          Done
            │             │
            ▼             │
        동작 실행         │
            │             │
            └──────┬──────┘
                   ▼
              Environment
```

모델이 응답할 때까지 보고서를 생성 중이라면 `idle`만 반환합니다. 브라우저에는 아무 입력도 보내지 않습니다. 어댑터는 계속 화면을 수집하다가 변화가 안정되거나 정해진 시간이 지나면 최신 화면을 보냅니다.

같은 페이지에서 배너가 움직이는 정도라면 보통 추론을 계속합니다. 어댑터는 클릭 직전에 대상을 확인합니다. 한 묶음의 동작이 끝나면 다음 요청에 최신 화면과 실행한 단계 및 건너뛴 단계가 담긴 내역을 함께 보냅니다.

> [!NOTE]
> **ESDA는 아직 실험 단계입니다.** 작업이 길어지면 대화 텍스트는 유지되지만 오래된 스크린샷은 모델의 컨텍스트에서 제외됩니다. 이때 몇 페이지 전에 본 가격처럼 해당 이미지에만 있던 정보를 놓칠 수 있습니다. 복잡한 추론이 필요한 작업에서는 효과가 없는 동작을 반복하거나 잘못된 결론을 내리기도 합니다.
>
> 상용 환경에 배포하려면 정보 유지와 오류 복구 방식을 더 개선하고, 실제 사용 조건에서 안정성과 안전성을 검증해야 합니다.

## 빠른 시작

### 1. 의존성 설치

[Node.js](https://nodejs.org/) 22.18 이상을 설치하세요. `package.json`이 있는 프로젝트 폴더에서 터미널을 열고 다음 명령을 실행하세요.

```sh
npm ci --ignore-scripts
```

`npm run demo`를 실행하면 스크립트로 모델의 응답을 재현합니다. 하역장 A를 검토하던 요청이 취소되고 트럭이 B로 배정되는 과정을 확인해 보세요. 브라우저, API 키, 네트워크 연결이 필요하지 않습니다.

### 2. 브라우저 설정 및 모델 선택

> [!TIP]
> 브라우저에서 조작을 자주 반복하는 작업에는 **DeepSeek Flash**를 가장 먼저 추천합니다. 두 번째 추천 모델은 **GPT-6.1 Terra**입니다. 지금까지 ESDA로 테스트한 결과, 스크린샷을 보낸 뒤 다음 동작을 받기까지 걸리는 시간이 Flash에서 가장 짧아 그사이 페이지가 바뀔 가능성도 줄어듭니다.

브라우저 예제를 실행하려면 [ego lite](https://github.com/citrolabs/ego-lite)를 설치하고 브라우저 설정을 마치세요. `ego-browser skill` 명령으로 안내서가 표시되는지 확인하세요.

핵심 루프와 브라우저 어댑터의 실행 환경 및 Windows 설정은 [플랫폼 안내](docs/platforms.md)를 참고하세요.

ChatGPT 계정으로 Codex에 로그인했다면 API 키 설정을 건너뛸 수 있습니다. Terra를 사용하려면 3단계의 `doctor`와 작업 실행 명령에 모두 `--provider codex --model gpt-6.1-terra`를 추가하세요. [Codex를 통해 실행할 때](docs/platforms.md#codex-with-chatgpt-sign-in) 기본 모델은 GPT-6.3 Astra입니다.

[config.example.json](config.example.json)을 본인만 읽을 수 있는 파일로 복사하세요. 이미 `config.local.json`이 있다면 해당 파일을 직접 편집하세요.

```sh
(umask 077 && cp -n config.example.json config.local.json)
```

텍스트 편집기에서 **`config.local.json`** 파일을 여세요. 사용할 제공사를 선택하고 해당 `apiKey`의 빈 따옴표 사이에 API 키를 붙여 넣으세요. 다른 제공사의 키는 비워 두세요.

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

- **DeepSeek**를 사용하려면 `defaultProvider`를 `"deepseek"`로 유지하고 `deepseek.apiKey`를 입력하세요. 기본 모델은 `deepseek-flash`입니다.
- **OpenAI**를 사용하려면 `defaultProvider`를 `"openai"`로 바꾸고 `openai.apiKey`를 입력하세요. Terra를 사용하려면 `openai.model`을 `"gpt-6.1-terra"`로 바꾸고 `effort`는 `"auto"`로 유지하세요.

파일을 저장하세요. Git은 이 로컬 파일을 무시하지만 키는 평문으로 저장됩니다. 예제 파일에는 인증 정보를 넣지 마세요.

### 3. 첫 브라우저 작업 실행

먼저 로컬 환경을 점검하세요. 키를 설정했다면 선택한 제공업체의 키 형식도 확인합니다. 브라우저를 실행하거나 API를 호출하지 않습니다. 작업을 시작할 때 키를 화면에 표시하지 않고 입력할 수도 있습니다.

```sh
npm start -- doctor
```

아래 예제는 재시도와 취소를 포함해 실행당 모델 요청을 최대 20회로 제한합니다. 요청 하나로 여러 동작을 수행할 수 있으며 작업을 완료하면 바로 종료합니다.

다음 명령은 방금 설정한 기본 제공사를 사용합니다. 작업 내용과 테스트 페이지의 스크린샷이 해당 제공사에 전송됩니다.

```sh
npm start -- --rounds 20 --url https://example.com "페이지의 주 제목만 원문 그대로 알려 주세요."
```

터미널에 모델 이름, 세션 ID, 각 턴의 소요 시간이 표시됩니다. ego lite가 [example.com](https://example.com/)을 엽니다. 작업이 성공하면 터미널에 **Example Domain**과 총 소요 시간이 표시되고 작업 탭이 자동으로 닫힙니다.

이번 실행에만 특정 제공사를 사용하려면 설정한 키에 맞는 명령을 실행하세요. 저장된 기본 설정은 그대로 유지됩니다.

**DeepSeek Flash**

```sh
npm start -- --provider deepseek --model deepseek-flash --rounds 20 --url https://example.com "페이지의 주 제목만 원문 그대로 알려 주세요."
```

**GPT-6.1 Terra (OpenAI API)**

```sh
npm start -- --provider openai --model gpt-6.1-terra --rounds 20 --url https://example.com "페이지의 주 제목만 원문 그대로 알려 주세요."
```

다른 작업을 실행하려면 따옴표 안의 문장을 바꾸고 필요에 따라 `--url https://example.com`을 변경하거나 생략하세요.

## 한 번의 판단으로 여러 동작 실행하기

OpenAI와 DeepSeek 모두 검색에 필요한 동작을 [DSL](docs/actions.md) 한 줄로 표현할 수 있습니다. [ego lite](https://github.com/citrolabs/ego-lite)가 각 단계를 검증하고 순서대로 실행합니다. 다음 세 동작을 묶으면 모델과 두 번 덜 통신해도 됩니다.

```text
click 420 96 || type 기계식 키보드 || press Enter
```

클릭으로 새 탭이 열리면 남은 단계는 실행되지 않습니다. 다음 모델 요청에는 새 스크린샷과 실행 내역이 포함됩니다. `step 2`는 직전 계획의 두 번째 단계에 있던 입력 문구를 가리킵니다.

```text
Executed 1/3 · click 420 96
Skipped · type (step 2) || press Enter
```

모델은 클릭을 반복하지 않고 상황을 다시 판단할 수 있습니다. 작업을 마치면 `done`과 답을 반환하고, 사람에게 제어권을 넘겨야 하면 `ask`를 반환합니다. [탐색 키](docs/actions.md#navigation-keys)를 연속 두 번 누르면 ESDA가 최신 스크린샷을 보내고 모델은 세 번째 입력 여부를 결정합니다.

- **페이지 확인** — 페이지 이동, 탭 전환, 화면 표시 영역의 변경으로 진행 중인 판단이 무효가 될 수 있습니다. 취소된 턴은 대화 기록에 남지 않습니다.
- **움직임 감지** — 로컬에서 프레임을 비교해 동영상처럼 반복해서 움직이는 영역을 찾습니다. 드라이버는 입력 직전에 활성 페이지와 클릭 대상 주변의 픽셀을 확인합니다.
- **좌표** — 모델이 받는 이미지에는 분홍색 커서와 청록색 십자 표시 네 개가 있습니다. 각 십자 표시 옆에는 중심 좌표가 표시됩니다. ESDA는 화면 복사본의 크기를 조정한 뒤 모델이 지정한 좌표를 원래 표시 영역에 맞게 변환합니다.
- **기록** — 채택된 텍스트는 대화에 남습니다. 채택된 턴이 25개가 되면 가장 오래된 15개 턴의 이미지를 한꺼번에 제거합니다. 다음 요청에는 최근 10개 턴의 이미지와 현재 화면이 포함됩니다.

스크롤, 드래그, 텍스트 입력과 각 동작을 실행하기 전의 확인 절차는 [동작 목록](docs/actions.md)을 참조하세요. [Chrome](src/environments/chrome/README.md) 드라이버는 아직 구현되지 않았으며 추후 개발을 위해 자리를 마련해 두었습니다.

## 두 스크린샷 사이에 무슨 일이 있었을까요?

모델이 받은 두 스크린샷에는 모두 ‘저장’ 버튼이 보입니다. 그사이에 버튼은 **저장 → 저장 중 → 저장됨 → 저장** 순으로 바뀌었습니다. 실행 내역은 클릭이 전달됐음을 알려 줍니다. 저장 성공을 알리는 문구는 중간 프레임에만 나타납니다.

자체 인프라에 ESDA를 배포한다면 키프레임을 고르기 전에 수집한 모든 프레임을 보존하는 로컬 기록 기능을 직접 구현할 수 있습니다. 화면과 모델의 결정, 실제 키보드 및 마우스 입력, 실행 결과를 [하나의 시간축](docs/architecture.md#from-keyframes-to-streaming-observations)에 맞춥니다. 이 기록은 네이티브 스트리밍 GUI 모델을 훈련하는 데도 쓰일 수 있습니다.

내장 `--replay` 옵션은 디버깅을 위해 선택된 스크린샷과 응답, 실행 전 점검 결과, 소요 시간을 저장합니다. 전체 프레임을 녹화하는 기능은 직접 구현해야 합니다.

## 고급 설정

| 제공사                                                | 기본 모델                                                                      | 인증 방식          | 추론 모드 설정                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| DeepSeek                                              | `deepseek-flash`                                                               | `DEEPSEEK_API_KEY` | [`thinking.type = "disabled"`](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)                                                        |
| OpenAI                                                | [`gpt-6.3-astra`](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `OPENAI_API_KEY`   | [Responses는 `reasoning.effort = "low"`, Chat Completions는 `reasoning_effort = "low"`](https://developers.openai.com/api/docs/guides/reasoning) |
| [Codex](docs/platforms.md#codex-with-chatgpt-sign-in) | `gpt-6.3-astra`                                                                | ChatGPT 로그인     | `low`                                                                                                                                            |

- CLI는 ESDA 설치 폴더의 `config.local.json`을 읽습니다. 다른 파일을 지정하려면 `--config PATH`를 사용하세요.
- 선택한 제공사의 환경 변수가 로컬 키보다 우선합니다. 둘 다 없으면 터미널에서 키를 요청하며 입력 내용은 표시하지 않습니다.
- 제공사별로 `model`, `effort`, `timeoutMs`를 설정하거나 `--model`, `--effort`, `--timeout-ms`를 사용하세요. `auto`에서는 Astra에 `low`, Terra에 `none`을 적용합니다. 기본 제한 시간은 60초이며 시간 초과 시 새 화면으로 최대 두 번 재시도합니다.
- OpenAI는 기본적으로 Responses를 사용합니다. Chat Completions를 사용하려면 `--api chat`을 지정하세요. `--provider openai --api chat --base-url https://your-host.example/v1`로 지정한 엔드포인트에 API 키, 작업 내용, 스크린샷이 전송됩니다. 신뢰할 수 있는 엔드포인트만 사용하세요.

## 실행 중인 작업 변경하기

macOS 또는 Linux에서 다른 터미널을 열고 `SESSION_ID`를 실제 세션 ID로 바꾸세요. 첫 번째 명령은 지시를 추가합니다. 두 번째 명령은 목표를 바꾸고 모델의 대화 기록을 지웁니다.

```sh
npm start -- --steer SESSION_ID "이동 간격을 줄여 줘."
npm start -- --steer SESSION_ID --replace "움직임을 멈추고 현재 화면을 설명해 줘."
```

이미 보낸 입력과 누적 사용량은 유지됩니다. [음성 클라이언트](docs/adapters.md#send-live-instructions)에서 `onReady` 또는 `sendMessage`로 확정된 텍스트를 보낼 수 있습니다.

## 일시 정지와 재개 및 기록 확인

```sh
npm start -- --keep --replay --rounds 20 "example.com의 주 제목을 찾아 주세요."
npm start -- --resume SESSION_ID --keep --replay "수동 작업을 마쳤습니다."
```

두 번째 명령은 작업이 일시 정지된 경우에만 사용하세요. `SESSION_ID`를 실제 세션 ID로 바꾸고 같은 제공사, 엔드포인트, 모델을 사용해야 합니다. 재개하면 에이전트가 제어권을 돌려받습니다. 입력 전송 도중 작업이 끊겼다면 `--verified`를 사용하기 전에 화면을 확인하세요.

| 옵션               | 기능                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `--keep`           | 성공 후에도 결과 탭을 열어 둡니다                                                          |
| `--replay`         | 모델에 보낸 이미지, 제안한 동작, 실행 전 점검 결과, 소요 시간을 오프라인 HTML로 저장합니다 |
| `--single`         | 한 턴에 동작 하나만 허용합니다                                                             |
| `--no-watch`       | 추론 중 브라우저 화면 캡처를 끕니다. 입력 전 검사는 유지됩니다                             |
| `--rounds N`       | 누적 한도 안에서 이번 실행의 요청 횟수를 제한합니다                                        |
| `--inline-images`  | DeepSeek에 임시 파일을 올리지 않고 요청에 이미지를 직접 포함합니다                         |
| `--directory PATH` | 세션 저장 경로를 기본값인 `~/.esda`에서 변경합니다                                         |
| `--help`           | 모든 CLI 옵션을 표시합니다                                                                 |

작업을 재개해도 한도는 초기화되지 않습니다. 한 작업의 누적 한도는 **모델 요청 500회, 입력 1,250회, 실제 실행 시간 30분**입니다. 재시도와 취소도 요청 횟수에 포함됩니다. 일시 정지 시 종료 코드는 2입니다. 사용자가 직접 제어권을 가져오거나 작업을 취소한 경우, 또는 오류로 종료된 경우에도 CLI는 누적 실행 시간, 전송이 확인된 입력 횟수, 토큰 사용량, 캐시 적중률과 DeepSeek Flash 예상 비용을 표시합니다. 사용량과 비용 집계에 포함된 요청 수도 각각 표시합니다.

## JavaScript SDK

이 패키지는 ES 모듈과 TypeScript 타입 선언을 제공합니다. 다음 예제는 저장소에서 바로 실행할 수 있습니다. 작업마다 새 모델 어댑터를 만드세요. SDK는 직접 전달한 옵션을 사용하며 CLI 설정을 읽지 않습니다.

```js
import { openai, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: '페이지의 제목을 읽고 알려 주세요.',
  url: 'https://example.com',
  model: openai({ apiKey: process.env.OPENAI_API_KEY }),
  rounds: 20,
});

console.log(result.status, result.message);
```

모델을 `deepseek({ apiKey: process.env.DEEPSEEK_API_KEY })`로 바꾸거나 사용자 정의 환경을 [`runAgent`](docs/adapters.md)에 전달할 수 있습니다. [코어 진입점](src/core/loop.js)은 이미지 처리 라이브러리를 불러오지 않고 실행할 수 있습니다.

## 데이터 및 보안

스크린샷, 채택된 동작 제안, 사용자 입력과 피드백은 선택한 모델 제공사에 전송됩니다. OpenAI에는 WebP 이미지가 요청에 직접 포함됩니다. DeepSeek는 기본적으로 한 번 실행하는 동안 동일한 이미지를 한 번만 업로드하고 만료 시간을 1시간으로 요청하며 종료 시 삭제를 시도합니다. 모델 키는 브라우저 워커에 전달되지 않습니다.

로컬 복구 데이터는 평문으로 저장되며 성공 후 삭제됩니다. 선택적으로 저장한 리플레이는 성공 후에도 남고 민감한 텍스트, 스크린샷, 거부된 응답을 포함할 수 있습니다. 비공개로 보관하고 실제 계정을 사용하기 전에 [보안 안내](SECURITY.md)를 읽어 보세요.

## 오프라인 데모 및 개발

[오프라인 예제](examples/offline.js)의 마지막에는 `3 requests · 1 input`이 표시됩니다. 첫 요청은 취소되고 두 번째 요청으로 트럭을 B에 배정한 뒤 세 번째 요청으로 결과를 확인합니다.

```sh
npm run demo
```

```sh
npm run check
npm run test:ego
```

첫 번째 명령은 서식, 린트, 공개 타입, 오프라인 테스트, 데모를 확인합니다. 선택 사항인 두 번째 명령은 정해진 화면 판정 규칙에 따라 실제 로컬 브라우저에서 루프백 주소의 테스트 페이지를 조작합니다. ego lite가 필요하며 API 키는 필요하지 않습니다.

[로드맵](docs/roadmap.md) · [벤치마크 계획](docs/benchmarks.md) · [변경 기록](CHANGELOG.md)

[기여 방법](CONTRIBUTING.md) · [보안](SECURITY.md) · [MIT 라이선스](LICENSE)
