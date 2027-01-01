# 听与说 · dsh-listen-speak 1.4.0

Windows 上给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 接上麦克风和音箱。点「呼叫」直接聊，或开启**待机监听**，喊一声「鲸鱼娘」，听到短音后再说问题。

## 从零开始

1. 准备 Windows、Node.js ≥22、带 Web 面板的 DSH、能录音的 DirectShow 麦克风、支持 dshow 的 FFmpeg（放进 PATH）和 Windows PowerShell。给桌面应用麦克风权限。建议戴耳机。
2. DSH → 设置 → 插件 → 添加插件，填 `dsh-listen-speak@1.4.0`，或填解压后的插件目录绝对路径。确认启用。源码目录可运行 `powershell -ExecutionPolicy Bypass -File install.ps1` 辅助检查，这不是模型安装器。
3. 本机听写与待机需要 Python（建议 3.11）和 `python -m pip install faster-whisper`。确认插件使用同一 Python。首次听写会下载 `large-v3-turbo`（约 1.5 GB，默认 hf-mirror.com，缓存 E:\asr\models）。没有 E 盘请先设置 `modelDownloadRoot` 为可写目录，详见[配置与依赖](docs/DETAIL.md)。默认 CPU/int8；CUDA 需自行配置依赖。
4. 打开侧栏「听」或设置 → 插件 → 听与说。先选 **Windows 系统音色**（需装中文语音），点「念出来」「听我一句」分别验证。新会话可调 `ear_health` 查看各引擎检查；未装可选引擎也可能报缺项。选好「对话发到」的会话，不选会自动用最近活跃的会话。

## 喊名字接通

- **默认关闭**。先点「测试唤醒词」，在 8 秒内单独喊一次，不发送消息。勾选「待机监听」即生效；关面板仍在听，Web 插件重启后会恢复。无 Web 服务的工具实例不自动开麦。
- 默认 `小鲸、鲸鲸、鲸鱼娘、大肥鱼`，输入框内可改，失焦保存。建议选家里不常说的三四字名字。只认完整呼唤（也可说「嘿，小鲸，在吗」），内置少量近音；**不要把问题和名字连在一句里**。
- 听见短音、状态变为「在听」后再提问。转写发进所选会话，正文按句念出，之后继续听。可开口打断，或单独说「挂断」「结束」「再见」「停」，也可点「挂断」。自动通话没听清或约 30 秒无人说话会回待机。**挂断不是关闭监听**；取消勾选才停待机并结束自动接通的通话。手动呼叫仍独立可用。
- 待机和测试始终只用本机 Whisper，不上传、不进声纹/情绪库、不记入通话日志。识别时创建临时 WAV，完成后删除；程序异常退出可能残留。不是硬件唤醒：有模型冷启动、CPU/显存开销和切段/转写空档，噪音、电视、同名呼喊可能漏唤或误唤。**不是身份验证**，请选权限合适的会话，征得周围人同意。

## 听与说的选择

- 耳朵默认本机，也可在「云端」选择兼容 OpenAI 的 `/audio/transcriptions`（如 `whisper-1`），此时普通录音和接通后的语音会上传。仅用云耳手动呼叫可不装 Whisper，待机仍要装。
- 四种嗓子：Windows SAPI (`system`)、本机 CosyVoice (`sovits`)、本机 Breeze (`breeze`，代码默认，另装模型)、云端 (`cloud`，兼容 `/audio/speech`，如 `gpt-4o-mini-tts`)。云端合成会发送朗读文字。地址可填 `https://api.openai.com/v1`，只用可信服务。Key 留空不改，**明文保存在本机**。
- 本机 CAM++ 声纹比对，面板录约 8 秒登记；emotion2vec 估计语气，可关闭「让语气影响回话」。语气提示影响回答，语速仅 CosyVoice 和云端支持。克隆音色用经授权的干净录音和准确逐字稿。
- 一只麦不分左右。播放打断靠能量阈值，不是回声消除。通话录音和合成文件可能保留在临时目录，通话日志含文字。不要公开设置、声纹、录音或原始日志。

## 工具和测试

`ear_devices` 列麦克风；`ear_health` 自检；`ear_listen` 听一句或录固定秒数；`ear_chat` 等一句（静音 0.6 秒收）；`mouth_speak` 朗读。待机开关只在面板设置，不新增工具。

源码仓库运行 `node --test test/wake.mjs`（模拟，不开麦）；`npm test` 另测设备、SAPI、Whisper；`npm test -- --wake` 增加合成称呼测试。实际效果请在本机用「测试唤醒词」确认。

[详细说明](docs/DETAIL.md) · [更新记录](CHANGELOG.md) · [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE)。模型、音色另受各自许可限制。反馈 QQ 群 **528109591**，请附版本、系统和脱敏后的报错。
