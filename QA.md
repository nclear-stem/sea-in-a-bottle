# 质量验证记录 · QA

环境：macOS · Apple M2 · Chrome 160.0.8195.44（headless / headed 均用 ANGLE Metal WebGL2）· Node 26.15 · ffmpeg 9.1。
最终构建：`index.html` 819,037 bytes（SHA-256 `321bc4b0150111255e23401d49b7416bca6611f8826b76099df72afe631bf3d4`，重复运行 `node scripts/build.mjs` 字节一致）。

## 1. 单文件与离线自包含
- 交互模式（file:// 直接打开）：`load → __SEA__.ready ≈ 0.42–0.85 s`，仅发出 1 个请求 `file:///.../index.html`；无外链 `link/script/img`，无网络字体、无 fetch、无 XHR。
- 内联 Three.js r170 与全部 CSS/JS：`index.html` ≈ 800 KiB；断网可完整运行。
- 控制台：无 error / warning / pageerror。

## 2. 功能与交互自动化（Playwright 驱动真实 Chrome）
| 项目 | 结果 |
| --- | --- |
| 拖拽环视 + 惯性、俯仰限位 | 通过（az 连续可 360°，el 6.5–64°） |
| 滚轮缩放、双指捏合逻辑 | 通过（dist 7.2–17.8） |
| 闲置自动恢复旋转 | 通过（停止交互 2.8 s 后渐入 1.55°/s 自动环绕；再次拖动立即停止） |
| 双击复位 / `R` | 通过（平滑回到 az 23° / el 18° / dist 13.0） |
| 按住 Space 风暴 | 通过：storm→1、风暴徽标 opacity=1、按钮高亮、蓄力条 100%、瓶体摇晃、闪电触发；松开后 ~2 s 内回落 |
| 按住底栏风暴按钮（鼠标/触摸 Pointer Events） | 通过（与 Space 相同）；释放/失焦自动复位 |
| 倍速 ×1 / ×4 / ×12 / 暂停（按钮与键盘 1–4） | 通过：×12 天时 20 s/日，暂停后 tod 冻结、海浪/船/鲸继续实时动画 |
| 时间显示与天色 | 通过：子夜/黎明/正午/黄昏四段 + 24h 钟点 + 进度条；图标日夜切换 |
| `H` 隐藏 HUD | 通过 |
| 响应式 | 1920×1080、1600×900、1280×720、1024×640 截图检查：无溢出、无重叠（≤1380px 隐藏右下角 meta，≤1120px 精简，≤860px 隐藏 hints 与标签、重排 dock） |
| 性能（1600×900 / 1920×1080，DPR1） | 稳定 **60 FPS**；draw calls 120–126；triangles ≈339k；瓶内体素实例 9,347 + 浪柱 1,876 + 粒子/气泡/雨等 |
| 自适应 DPR | 持续 <46 FPS 时逐级降 DPR（最多两档），交互模式启用 |

## 3. 瓶内封闭性审计（`node scripts/verify-containment.mjs`）
以固定步长 1/30 s 推进 **420 帧**（14 s：平静黄昏 → 鲸鱼第一次跃身/入水 → 暮色 → 子夜前后 → 风暴渐起并持续），对瓶内所有可见实例/网格的全部包围盒角点逐点验证 `r = hypot(y,z) ≤ innerRadius(x)` 且 `x ∈ [-4.12, 3.66]`；覆盖对象：岛体与全部体素陈设（6,300+ 实例）、玻璃/软木/蜡封以外的静止物、船体/船帆/旗帜/索具（逐顶点精确检查）、鲸鱼全部体素、6 海鸥、24 条鱼、3 浮标、2 螃蟹、积云（普通 5 + 风暴 3）、太阳/月亮（可见时）、灯塔光束（解析界）、飞沫粒子池、GPU 气泡/雨/萤火（解析界）、灯塔/宝箱/小屋光束与光晕。

最终结果：
```
max radial overage = -0.014366  (负值 = 仍在内腔安全侧)
worst instance    = island-static[6139]  x=-1.76 y=-1.33 z=0.66  r=1.49  limit=1.50
axis overage      = 无 (xover = -9)
```
- 风暴中瓶壳（玻璃 + 软木 + 蜡封 + 吊牌）绕瓶轴摇摆（`rotation.x` 最大 ±0.085+0.025 rad），水体/天空/内景保持固定，水面始终水平；圆形内腔截面保证摇晃不改变包络。
- 船体升沉上限 +0.018、纵摇 ±0.24 rad、横摇 ±0.115 rad，桅顶/帆桁/旗在风暴中亦不触壁。

## 4. 成片校验（`video/sea-in-a-bottle.mp4`）
- 容器/流（ffprobe）：45.000 s，1080p，30/1 fps，1350 帧，H.264 High@L4.1，yuv420p，tv/bt709/bt709/bt709，视频 13.68 Mbps，总码率 13.88 Mbps；AAC-LC 48 kHz 立体声 192 kbps 45.000 s；78,071,773 B（≈74.5 MiB）；moov 位于 mdat 前（faststart）。
- GitHub 体积适配：原始 CRF 15 成片为 108,938,088 B（≈104 MiB），超过 GitHub 100 MiB 单文件限制；仓库内成片由原片以 `-preset slow -crf 17` 二次编码（音频流直接 copy）得到，与原片对比 SSIM 0.9920 / PSNR 47.0 dB（min 44.9 dB），帧数/时长/音轨/响度完全一致；原始 CRF 15 版本保存在工作区上级 `../sea-in-a-bottle-crf15-original.mp4`。
- 响度（ffmpeg ebur128，成片 AAC）：**Integrated −16.0 LUFS，LRA 5.8 LU，True Peak −1.8 dBFS**；WAV 源 −16.0 LUFS / TP −2.1 dBFS。
- 音画同步：闪电帧 27.13 / 29.27 / 31.07 / 32.77 s ↔ 雷声同刻；鲸跃水花 [4.9, 7.9] + 13k s（6.4 / 19.4 / 32.4 s 峰值）；4 条字幕与 4 段天时/风暴标签逐一核对一致。
- 画面抽查（1080p 成片解码抽帧，见 `shots/film-*.png`）：片头标题（scrim 后 eyebrow 清晰）、6.4 s 鲸跃、12.2 s 正午、19.4 s 夜鲸、27.1 s 闪电、32.4 s 风暴鲸跃、38.6 s 金色黎明、41.6 s 片尾标题均正常；无穿模、切边、跳帧或露出瓶外元素。
- 渲染稳健性：本机环境约 32 s 回收 Chromium（裸空白页亦在 31.8 s 断开）；成片采用 7 次浏览器轮换 + 确定性预滚（预滚 4,924 帧，16 s 额外耗时），同一 ffmpeg 管道连续编码；轮换边界帧间连续性比值 0.80–1.08，重渲对照 PSNR 44–46 dB。
- 完整性与哈希：仓库内精编版 `4747c9f61565f6add8229006933a3156d7fa8dfd223dd816ee48e44680038be1`（原始 CRF 15 版 `2b1e12c8abe7da090721e79400a892542b9e356b501ed4d93f116ccb28f811fa`）。

## 5. 复现命令
```bash
node scripts/build.mjs                         # 单文件构建（确定性）
node scripts/verify-containment.mjs            # 封闭性审计（约 15 s）
node scripts/shot.mjs --out test.png --w 1920 --h 1080 --tod 0.735 --speed 0 --weather 0 --steps 1 --hud 0 --overlay none
node scripts/shot.mjs --timeline --times 6.4,19.4,27.2,32.4 --exact --w 1920 --h 1080
node scripts/render-video.mjs --draft --exact  # 960×540@15 快速预览
node scripts/render-video.mjs                  # 正式 1080p30 成片 + 配乐（自动轮换/预滚，约 2–3 分钟）
```

## 6. 已知限制
- 动画中的漂移云、船、帆、索具、粒子为逐帧顶点/实例变换；`verify-containment.mjs` 对静态实例与主要动态实例逐角点检查、对雨/气泡/光束做解析界检查，未对每个着色器位移后的浪柱顶点单独做 GPU 读回（其参数域在建模时已按内腔半径约束）。
- 实时帧率依赖硬件；集成显卡或 4K 全屏可能触发自适应 DPR 下调。
- 写实风书房贴图为程序化 Canvas 插画（无外部位图/字体）。
- 环境限制：本机 Chrome 单进程存活约 32 s，故正式渲染耗时多于理论值（2m18s）；脚本已自动做浏览器轮换 + 预滚以适配该限制，在普通环境也会同样稳定运行。
