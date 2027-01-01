# 听与说 1.4.0 · 操作与配置

## 先试一轮

Windows 上准备 Node 22+、DSH Web、带 DirectShow 的 FFmpeg、可用麦克风和扬声器。插件不打包 Python、模型、音色服务。安装后在侧栏「听」或设置 → 插件 → 听与说中，选麦克风、Windows 中文音色，先「念出来」，再「听我一句」。没准备好模型时先别开常驻。`ear_devices` 查设备；`ear_health` 查 FFmpeg、Python、播放器、设备及可选服务，**不等于模型下载或云端鉴权成功**。

1. 选「对话发到」：按标题搜索，存为 `voiceSessionId`，留空在接通时选最近活跃会话。建议专用低权限会话。点「呼叫」手动开始；不需要唤醒词。
2. 要免手动，先点「测试唤醒词」，等状态灯亮，8 秒内独立喊名字。只测一次，不接通。打开「待机监听」后不用留在面板；此开关会保存，下次启动 Web 插件仍有效。
3. 单独说「鲸鱼娘」或「嘿，小鲸，在吗」，停一下。**提示音响完、状态变成在听再问**；「小鲸今天天气怎样」不会接通。名字本身不作为问题。看状态灯区分等唤醒词、在听、在想、在说。接通后听一句 → 转写 → 发到所选会话 → 只读助手正文流 → 继续听。
4. 说「挂断」「结束」「再见」「停」或点「挂断」结束本次通话。自动通话没听清或约 30 秒没人说话也会回待机；手动连续呼叫允许空轮。循环有轮数上限。挂断停止本地跟读，不能撤回已提交的会话请求。取消「待机监听」会同时挂断自动通话，不影响独立手动呼叫。

## 唤醒与隐私

- `wakeEnabled` 必须为 JSON 布尔值，默认 `false`。`wakeWords` 默认 `小鲸、鲸鲸、鲸鱼娘、大肥鱼`，可在面板输入，失焦保存。中英文逗号、分号、顿号或换行分隔；去标点空白、去重，最多 16 个 2–16 字的名字，不接受挂断口令。名字删除后其内置近音也失效。自定义名字请自行加常见错字。
- 按整句匹配，允许重复一次、少数招呼语和「在吗」，不做任意子串命中。内置部分近音如小京、晶晶、清清，家里有重名就换用长名字。电视或旁人也可能接通，声纹不作身份授权。
- Web 插件后台用 FFmpeg 每 30 ms 判能量，约 0.51 秒静音断句，每段最多等 30 秒。只转写含人声、以静音结束的短片段（含前后缓冲不超过 6 秒）；测试和待机都只用本地 faster-whisper，不上传、不写入会话、识别人声列表或通话日志。识别用临时 WAV，结束后删除，崩溃可能残留。首次加载、重开麦和识别期间存在空档，不是低功耗硬件关键词检测。监听失败面板提示，约 10 秒后重试。
- 手动录音、登记声纹、克隆录音、朗读、自检会暂停待机；通话占用设备时先挂断再录。开口打断基于能量检测，流式对讲会尝试保留插话供下一轮转写。外放回声可能被误当作插话，建议戴耳机。单麦不定位左右。
- 选云耳后普通录音和接通后的录音（含插话）交给 `cloudAsrBaseUrl/audio/transcriptions`；选云嘴后朗读文字交给 `cloudBaseUrl/audio/speech`。即便全本机听说，接通后的转写也会进 DSH 和所选模型。请征求周围人的同意。
- 默认目录 `~/.dsh-listen-speak/`：`settings.json` 含**明文 Key**，界面只显示是否配置，空 Key 不覆盖；`voice.log` 含通话文字和回复片段；声纹和克隆参考音也在本机。一般录音、插话和合成 WAV 留在系统临时目录下的 `dsh-listen-speak/`，可改 `workDir`。不要分享原始目录、日志或密钥。

## 依赖与配置

设置文件优先于安装配置，再用默认值。面板即时保存；手工编辑请先备份，保留原字段，重新加载插件。示例（路径换成自己机器的）：

```json
{
  "asrPython": "C:/Python311/python.exe",
  "modelDownloadRoot": "C:/Voice/models",
  "asrDevice": "cpu",
  "ttsEngine": "system",
  "wakeEnabled": false,
  "wakeWords": "小鲸、鲸鲸、鲸鱼娘、大肥鱼"
}
```

- 本地耳朵：同一 Python 中装 `python -m pip install faster-whisper`，默认 `large-v3-turbo`、中文、CPU/int8。默认缓存 E:\asr\models，首次从 hf-mirror.com 下载约 1.5 GB。CUDA 需正确的 cuDNN/cuBLAS 及显存，必要时设置 `cudaDllDirs`。普通 `ear_listen` 不指定秒数时静音约 1.2 秒收，最长 15 秒；指定秒数可固定录音。`ear_chat` 默认静音 0.6 秒、最长 20 秒。
- 本地可选分析：同一环境装 `python -m pip install numpy soundfile sherpa-onnx onnxruntime`，首次用时从 hf-mirror 下载模型到插件数据目录的 `models/`。CAM++ 约 27 MB，登记约 8 秒，按余弦相似度比对（`speakerAccept` 0.35、`speakerMargin` 0.08），疑似时面板可确认补样。emotion2vec 约 370 MB，估计语气而非理解语义。噪音、合成音、距离会影响结果。`recognizeVoices`、`recognizeEmotion` 默认开，不需要可分别设 `false`。面板「让语气影响回话」对应 `toneAdapt`，默认开，流式对讲会按情绪加文字提示，部分引擎同步调整语速（难过 0.9、害怕 0.92、生气 0.95、开心 1.05）。
- `mouth_speak` 四种引擎：`system` 用 Windows SAPI，播放用 PowerShell SoundPlayer；`sovits` 实为 CosyVoice，需自行准备兼容的 `feiyu_server.py`、环境和模型（`cosyDir`、`cosyPython`，默认端口 9880），**包中不含该服务**；`breeze` 需能在 `ttsDir` 用 `ttsPython` 运行 `python -m breeze_infer.api` 和 `ttsModel`，默认端口 7860，较吃显存；`cloud` 用 OpenAI 兼容接口。仅 CosyVoice 和云端接受语速联动。克隆需经授权的约 20 秒清晰录音和逐字稿，仅支持相应本地服务。
- 面板「云端」填可信地址（默认 `https://api.openai.com/v1`）、Key 和模型，嘴可用 `gpt-4o-mini-tts`，耳可用 `whisper-1`。耳朵 `asrProvider` 默认 `local`，可切 `cloud`；云耳默认沿用云嘴地址和 Key，支持 `cloudAsrBaseUrl`、`cloudAsrKey` 单独配置。

## 本机接口与排查

`/listen-speak/api/` 下有 `config`、`status`、`health`、`listen`、`speak`、`wake-test`、`converse-stream`、`converse-stream/stop`、会话、克隆和声纹等路由。仅供本机使用，POST 发 JSON。`status` 返回 `state`、`detail`、`inCall`、`wakeEnabled`、`wakeError`。不需要新增工具。

若无法接通，先关待机，验证「听我一句」「念出来」、选定会话和手动呼叫，再测单独称呼。仅云端听写成功不能说明本机 Whisper 可用。要回退，先关闭监听、挂断，备份设置，再从插件管理切回上一版本。反馈 QQ 群 **528109591**。
