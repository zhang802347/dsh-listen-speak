# 听与说

## 它做什么

给 agent 装一只耳朵和一张嘴，全部在本机跑：

- **听**：用麦克风录一段话，经 FFmpeg 存成 16 kHz 单声道，交给本机的 faster-whisper 转成文字。
- **说**：把文字交给本机的 Breeze TTS 合成语音，从默认音箱放出来。
- **看设备**：列出系统认到的麦克风，挑一个默认的。
- **自检**：把 FFmpeg、Python、Whisper、麦克风、播放器、语音服务逐项查一遍。

## 怎么用

在会话里直接说人话就行：

- 「听我说两句」→ 调 `ear_listen` 录默认 6 秒。
- 「别用机器音，用你自己声音念一遍」→ `mouth_speak`，`engine=breeze`。
- 「快一点，就用系统音」→ `mouth_speak`，`engine=system`。
- 「先看看麦克风认到没有」→ `ear_devices`。
- 「你听得见吗」→ `ear_health`。

## 设置页

**设置 → 插件 → 听与说** 的页面里有一张卡；左边的图标栏里也有一个「听」，点进去是同一套东西的整页版本（听和说分两栏）。

- 一排状态灯：FFmpeg、faster-whisper、麦克风、播放器、Breeze、系统音色，带「刷新状态」。
- 麦克风下拉（含「自动」）、录几秒、引擎下拉（Breeze / Windows）、音色下拉、语气一句话。
- 一个输入框加「念出来」按钮，直接试听。
- 「听我一句」按钮，录完把认出的字显示出来。

### 听语气

- 模型：emotion2vec_plus_base 的 ONNX 版（约 370MB），第一次用时自动下到 `~/.dsh-listen-speak/models/`
- 输出 9 类：生气 / 嫌弃 / 害怕 / 开心 / 平静 / 说不上 / 难过 / 惊讶 / 听不出
- 每句听完顺手算一遍，约 1 秒（CPU）；面板「已识别人声」里每句旁边带一个语气标签
- 太长的只取最后 8 秒——语气看最近这一段更准
- 限制：合成音、朗读腔、环境噪声都会让它偏向「平静」；它读的是声音，不是内容
- **怎么用**：生气 → 提示模型回短、别硬顶，语速 0.95；难过 → 软一点，语速 0.9；害怕 → 先稳住，0.92；开心 → 松快，1.05；平静不加提示。提示做成一句话头拼在转写前面进对话，语速只对 CosyVoice 和云端生效（Breeze、系统音色不支持）。面板「已识别人声」里勾掉「让语气影响回话」就关。

### 认人（声纹）

- 模型：CAM++（3D-Speaker，中文 16k），27 MB，第一次用时自动从 `hf-mirror` 下到 `~/.dsh-listen-speak/models/`
- 底：面板里写名字，录 8 秒；一个人最多留 5 条向量
- 每句听完顺手算一遍声纹，跟库里比余弦；默认 0.35 以上算认识，第一名和第二名差不到 0.08 就标「像」并让你点一句确认，确认后把这条向量补进那个人
- 小窗：最近 6 句的识别结果 + 疑问按钮；`测试` 那条路由可以拿一段 wav 试认
- 限制：环境噪声、变声、离麦远近都会掉分；只认中文常用训练集里的音色；认不出就说「没认出来」，不硬猜

### 云端（可选）

任何 OpenAI 兼容的服务都行：

- 嘴：`POST {cloudBaseUrl}/audio/speech`，字段 `model / input / voice / response_format=wav`
- 耳：`POST {cloudAsrBaseUrl}/audio/transcriptions`，multipart `file + model`

设置里填地址、Key、嘴模型、耳模型，引擎选「云端」、耳切成「云端」。Key 明文存在本机 `settings.json`，只发给你填的地址，插件不上报。

没配 Key 时选云端会直接报一条中文错误，不会静默失败。

### 音色

三个嗓子：

- **CosyVoice（快）**：本机 `D:\CosyVoice-src\CosyVoice-main`，0.5B，零样本克隆。一句 3 秒音频约 5 秒合成，显存 ~2G。
- **Breeze**：自然，慢，吃满 7.9G 显存。
- **Windows**：系统音色，最快，机器味。

Windows 那边用系统装好的 SAPI 音色，这台机器上看到 4 个：慧慧桌面版、慧慧、瑶瑶、康康。为了看见后两个，插件会优先用 pwsh 7 而不是 Windows PowerShell 5.1。

### 流式与打断

- **说完就停**：录音时每 30 ms 算一次能量，先等开口，再等静音；停 1.2 秒就收，最长 15 秒。不用再猜该录几秒。
- **听写**：默认走显卡（`asrDevice: cuda`）。7 秒的话，CPU 要 6.5 秒，显卡 0.45 秒；第一次要加载 16 秒，之后一直热着。Whisper 不再二次切段（录音那层已经掐过静音），13.8 秒的长句 0.83 秒转完。
- **切句先念**：回复按句号、问号、分号切句（一句超过 60 字再按逗号断），第一句合成完就开始放，后面的句子里一边放一边合成。
- **打断**：播放期间一直开着麦录，你开口超过 0.24 秒，播放立刻停，这半句留着接着转写，不用重复说。录音从头到尾都在，插话那一下的头几个字不会丢。回声大或者音箱开太响时可能误触，阈值在 `lib/recorder.js` 的 520。
- **直接对话**：听 → 转文字 → 用 `sessionController.prompt` 发进会话 → 跟着 `follow` 的助手流，**出一句、合成一句、念一句**，不用等整轮跑完。推理过程不念，只念正文里的 `text-delta`。你插话就把后面剩下的停掉。
- **状态灯**：「呼叫」旁边一个灯：待机 / 在听 / 在想 / 在说，超过 1 秒带秒数，鼠标悬停看具体在做什么（听你说、转写、等回答）。数据来自 `/listen-speak/api/status`，面板每 0.7 秒拉一次。
- **对话发到哪个会话**：面板上有「对话发到」搜索框，模糊匹配会话标题（字按顺序出现就算），最多列 8 条。选过一次就记在 `settings.json` 的 `voiceSessionId` 里；留空仍是「自动」——挑最近动过的那个。


### 克隆音色

面板下面那块「克隆音色」：录一段 20 秒左右的干净人声，把它说的字逐字填进文字稿，起个名字存下来。之后音色下拉里就多一项，用那个声音念。

要求不高但别糊弄：录音里不能有音乐、别人的声音、大回声；文字稿一个字都不能错——克隆靠它对齐音素。存好的参考音在 `~/.dsh-listen-speak/voices/`。

页面上的改动写到 `~/.dsh-listen-speak/settings.json`，保存即生效。读写的优先级是：设置文件 > 补丁配置 > 自动探测的默认值。面板背后是四条只接受本机回环地址的接口：`/listen-speak/api/config`、`/listen`、`/speak`、`/health`。

四个工具的名字和参数：

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `ear_listen` | 录音 + 转文字 | `seconds`（1–60，默认 6）、`device`、`language` |
| `mouth_speak` | 合成 + 播放 | `text`（必填）、`style`、`engine`（`breeze`/`system`）、`play` |
| `ear_devices` | 列麦克风 | 无 |
| `ear_health` | 自检 | 无 |

录音文件名是 `listen-<时间戳>.wav`，合成的音频是 `speak-<时间戳>.wav`，默认放在系统的临时目录 `dsh-listen-speak/` 下；`workDir` 可以改。

## 本机依赖

插件不自带模型和运行时，需要机器上已经装好这三样：

1. **FFmpeg**：录音用它的 dshow 输入。默认找 `D:\tools\ffmpeg\...\bin\ffmpeg.exe`，找不到就用 PATH 上的。
2. **faster-whisper**：装在某个 Python 里，模型走 Hugging Face 缓存（默认 `E:\asr\models`，换国内镜像下载）。默认模型 `large-v3-turbo`。
3. **Breeze TTS**：一份能跑 `python -m breeze_infer.api` 的源码目录和 `.venv`，模型目录也在里面。

Windows 自带的 SAPI 音色作备用嗓子；播放走系统自带的 SoundPlayer，不需要额外组件。

## 配置

写在 profile 的 `cordis.patch.yml`，覆盖这一行的 `config`。所有字段都可省略：

```yaml
- id: listen-speak
  name: 'dsh-listen-speak'
  config:
    ffmpegPath: 'D:\tools\ffmpeg\ffmpeg-master-latest-win64-gpl\bin\ffmpeg.exe'
    asrPython: 'C:\Users\me\AppData\Local\Programs\Python\Python311\python.exe'
    asrModel: large-v3-turbo
    asrDevice: cpu            # cuda 也行，但要给 cudaDllDirs 指到 cuDNN/cuBLAS
    modelDownloadRoot: 'E:\asr\models'
    micDevice: ''             # 空 = 自动挑，跳过虚拟声卡
    ttsEngine: breeze         # breeze | system
    ttsDir: 'D:\breeze-tts'
    ttsModel: 'D:\breeze-tts\models\breeze-tts-2'
    ttsStyle: '一位声音清亮、语气温柔的年轻女性，语速偏慢，声音有点低。'
    workDir: 'D:\tmp\listen-speak'
```

## 已知边界

- **慢**：Breeze 在这台 8 GB 显存的 3070 上大约是实时的 5–7 倍耗时，一句十来字要 10–20 秒。想快就用 `engine=system`。
- **不能同时用显卡**：Breeze 服务常驻会占满显存，所以 `asrDevice` 默认是 `cpu`。麦克风只有一个时，分辨左右、远近做不了——那要两只麦克风。
- **只认音色、认人、听语气还没做**，接口留着，后面单独加。
- **录音是固定时长**，不是“你说完就停”。说长句就把 `seconds` 调大。
- 麦克风和音箱是独占资源，四个工具串行跑，不会互相打断。

