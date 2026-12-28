# 听与说 · dsh-listen-speak

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 agent 装耳朵和嘴。

不是角色扮演的语音皮肤：麦克风真的进，音箱真的出，中间接的是你自己的会话。

- **听**：麦克风 → 说完就停 → Whisper 转文字（本机显卡，或云端）
- **说**：文字 → CosyVoice / Breeze / 云端 TTS / Windows 音色，边生成边念
- **对讲**：点「呼叫」，说完就答，答完接着听；你一开口就能打断；点「挂断」收
- **认人**：录 8 秒存声纹，之后知道说话的是谁；像两个人的会反问你一句，确认后记住
- **听语气**：每句顺手判一下生气/开心/难过/平静（emotion2vec，约 370MB，本机跑），还会影响回话长短和语速；面板能关
- **克隆**：一段 20 秒的干净录音 + 逐字稿，存成自己的音色

## 三种用法，按省事排

| 方式 | 要装什么 | 一句话 |
| --- | --- | --- |
| **云端 Key** | 一个 OpenAI 兼容的 Key | 什么都不用下，最快 |
| **系统音色** | 无 | 机器味，但零依赖、零延迟 |
| **本机 CosyVoice** | 约 13 G 模型 + 6 G 环境 | 免费、快、能克隆，装起来最费事 |

三种可以随时在面板里切。[本机 Breeze](#本机-breeze可选) 还有一档更自然但很慢的。

## 装

1. 插件目录放到任意位置，记下绝对路径。
2. DSH → 设置 → 插件 → **添加插件** → 填目录路径（本地安装）。
3. 回插件列表确认它已启用，开一个新会话跑 `ear_health`。

命令行自检（不下载任何东西，只查缺什么）：

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

## 云端 Key（最省事）

面板「云端」那一块，填：

- **地址**：`https://api.openai.com/v1`，或任何兼容的转发地址
- **Key**：`sk-…`（明文存在本机 `~/.dsh-listen-speak/settings.json`，只发给你填的地址）
- **嘴模型**：`gpt-4o-mini-tts` 之类
- **耳**：切成「云端」，模型填 `whisper-1` 之类

然后引擎选「云端」。Key 留空保存＝不改。

## 本机听写（推荐配合云端或 CosyVoice）

```powershell
python -m pip install faster-whisper
```

第一次听写会自动从 `hf-mirror.com` 拉 `large-v3-turbo`（约 1.5 G），默认放 `E:\asr\models`。
显卡可用就走 `cuda`（7 秒的话 0.45 秒转完），不行会自动退回 CPU。

## 本机 CosyVoice（可选，快嘴 + 克隆）

比 Breeze 省显存、快 5 倍，模型 0.5B：

```powershell
git clone https://github.com/FunAudioLLM/CosyVoice.git D:\CosyVoice-src\CosyVoice-main
# 子模块 Matcha-TTS 也要
cd D:\CosyVoice-src\CosyVoice-main
python -m venv .venv
.\.venv\Scripts\pip install torch==2.3.1+cu121 torchaudio==2.3.1+cu121 --index-url https://download.pytorch.org/whl/cu121
.\.venv\Scripts\pip install -r requirements.txt
```

模型用 [FeiyuVoice 发布包](https://huggingface.co/) 里的 `models/Fun-CosyVoice3-0.5B-2512` + `feiyu_cute_F6_0040.pt`，放到
`D:\FeiyuVoice\models\FeiyuVoice-CosyVoice3\`，插件自带 `feiyu_server.py` 会起在 9880。

> Feiyu 音色包是研究/非商用授权，二次分发前先看原仓库的许可。

## 本机 Breeze（可选）

约 7.9 G 显存、一句十几秒。装法见 `docs/DETAIL.md`。适合「不在意慢，只要自然」。

## 面板

- 左边图标栏「听」，或设置 → 插件 → 听与说
- 一排状态灯：FFmpeg / faster-whisper / 麦克风 / 播放器 / 合成服务 / 系统音色
- 呼叫 / 挂断、实时状态灯（待机·在听·在想·在说）
- 麦克风、录几秒、引擎、音色、语气
- 对话发到哪个会话（模糊搜索）
- 克隆音色、云端 Key

## 工具

| 工具 | 干什么 |
| --- | --- |
| `ear_listen` | 听一段（说完就停），转文字 |
| `ear_chat` | 对话用的听：静下来 0.6 秒就交卷，适合一轮一轮聊 |
| `mouth_speak` | 念一段，`engine=sovits/breeze/cloud/system` |
| `ear_devices` | 列麦克风 |
| `ear_health` | 自检 |

## 速度（RTX 3070 实测）

| 环节 | 时间 |
| --- | --- |
| 说完判定 | 1.2 秒静音 |
| 听写（CUDA） | 0.45 秒 / 7 秒音频 |
| 合成（CosyVoice） | 约 1.5 倍实时 |
| 合成（云端） | 通常 1 秒内 |
| 整趟对讲 | 6 ~ 9 秒开口 |

## 边界

- 本机听写和 CosyVoice 各吃约 2 G 显存，8 G 卡刚好
- 打断时你头几个字也会留下（播放期间一直录着），不会丢
- 说话中间停顿超过 1.2 秒会被当成说完
- 不分左右、不认人、不听语气：都还没做
- Key 明文落盘；不要把它放进公开仓库

## 许可

代码采用 MIT + NO CLAUDE License（MITNC-1.0），见 `LICENSE`。模型和音色各有各的许可，跟本插件分开。

## 反馈

QQ 群 **528109591**。报 bug 带上：版本号、系统/显卡、卡在哪一步；通话日志在 `~/.dsh-listen-speak/voice.log`。

每次更新的说明见 [CHANGELOG.md](CHANGELOG.md)，插件面板里也能直接看。
