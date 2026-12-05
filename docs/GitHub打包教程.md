# 没用过 GitHub，怎么把安卓安装包打出来（超详细版）

> 你不需要写代码、不需要装 Android Studio、不需要懂 git。
> 只要有一台电脑（Windows 或 Mac）、一个邮箱，跟着下面做 6 步，大约 20 分钟。
> 最后你会拿到一个 `app-debug.apk`，装到老人的安卓手机上。

**一句话原理**：GitHub 是一个放代码的网站，它自带一台"免费电脑"（GitHub Actions）。
你把代码传上去，它就按仓库里的说明书（`.github/workflows/android.yml`）帮你编译出 APK，你下载就行。

---

## 开始之前

你需要：

- [ ] 一台电脑（**不能用手机操作**，上传几十个文件手机做不了）
- [ ] 一个能收邮件的邮箱
- [ ] 老人的安卓手机（安卓 8.0 以上）
- [ ] 已经解压好的 `kandejian` 文件夹（就是项目源码）

时间：注册 5 分钟 + 上传 5 分钟 + 编译 5 分钟 + 安装 10 分钟。

---

## 第 1 步：注册 GitHub 账号

1. 电脑浏览器打开 <https://github.com/signup>
2. 依次填：
   - **Email**：你的邮箱
   - **Password**：至少 15 位，或者 8 位以上且包含数字和字母
   - **Username**：用户名，只能用英文、数字、减号，例如 `zhangsan-2026`
   - 国家选 China，输入验证码
3. 点 **Create account**
4. GitHub 会给你发一封验证邮件，打开邮件点 **Verify email address**
5. 如果页面让你选套餐，选 **Free**（免费）就行，不用填银行卡

> ✅ 检查点：登录后能看到 <https://github.com> 首页，右上角是你的头像。

> ⚠️ 不验证邮箱的话，Actions 可能不给你跑。

---

## 第 2 步：新建一个仓库（Repository）

"仓库"就是放这个项目的地方。

1. 点右上角 **+** → **New repository**
2. 填写：
   - **Repository name**：`kandejian`（只能英文）
   - **Description**：随便写，比如"给爸妈的屏幕共享"
   - **Public / Private**：选 **Public**
     - 选 Public 编译完全免费、不用管额度；代码里没有任何密码，公开没关系。
     - 如果你介意，选 Private 也能用（每月免费 2000 分钟，够用），但个别账号会要求先绑定付款方式。
   - 下面的 **Add a README file**、**Add .gitignore**、**Choose a license**：**三个都不要勾**
3. 点绿色 **Create repository**

> ✅ 检查点：进入一个空仓库页面，中间写着 "Quick setup — if you've done this kind of thing before"。

---

## 第 3 步：上传代码（最容易出错的一步，仔细看）

### 3.1 先找到要传的东西

解压 `kandejian-src.zip`，会得到一个 `kandejian` 文件夹。双击进去，你应该看到：

```
.github      ← 以点开头，可能不在最前面
android
dist
docs
server
test
web
.gitignore
LICENSE
package.json
README.md
start.bat
start.sh
```

> 如果看不到 `.github`、`.gitignore` 这种以点开头的文件：
> Windows 在文件夹顶部点 **查看 → 显示 → 隐藏的项目**；
> Mac 按 `Cmd + Shift + .`。

### 3.2 上传

1. 回到刚才的仓库页面，点页面中间那行蓝字 **uploading an existing file**
   （或者点 **Add file** → **Upload files**）
2. **不要**把整个 `kandejian` 文件夹拖进去！
   正确做法：在 `kandejian` 文件夹里按 `Ctrl + A`（Mac 是 `Cmd + A`）**全选里面的所有东西**，
   然后把这一堆一起拖进浏览器的虚线框里。
3. 等进度条走完（大概几十秒）。
4. 页面往下拉，在 **Commit changes** 框里随便写一句，比如 `first upload`，
   点绿色的 **Commit changes**。

### 3.3 检查（非常重要）

传完后回到仓库首页，**应该直接看到**这些名字：

```
.github   android   dist   docs   server   test   web   package.json   README.md ...
```

❌ 如果首页只有一个 `kandejian` 文件夹，说明你把文件夹本身传上去了，路径多了一层，
自动打包不会工作。解决：删掉仓库里那个文件夹（点进去 → 右上角 ... → Delete directory），
然后按 3.2 重新"全选里面的内容"再拖。

> ✅ 检查点：首页能看到 `android` 和 `.github`，并且 `.github/workflows/android.yml` 存在
> （点 `.github` → `workflows`，里面有 `android.yml`）。

---

## 第 4 步：等它自动打包

上传完成的那一刻，GitHub 通常**已经自动开始编译**了。

1. 点仓库顶部的 **Actions** 标签
2. 左边会看到一个工作流：**构建安卓安装包**
3. 点进去，能看到一条运行记录，前面是黄色小圆点（转圈）= 正在编译
4. 大约 3~6 分钟，变成**绿色对勾** = 成功

如果 Actions 页面是空的、或者提示 "Get started with GitHub Actions"：

- 说明 `.github/workflows/android.yml` 没传上去（回到 3.3 检查）；
- 或者这个仓库禁用了 Actions：点 **Settings** → 左边 **Actions** → **General** → 选 **Allow all actions and reusable workflows** → Save。

**手动触发**（想重新跑一次时）：

1. 点 **Actions** → 左边 **构建安卓安装包**
2. 右上角有个 **Run workflow** 按钮 → 点开 → 绿色 **Run workflow**
3. 刷新页面，等新的运行记录出现

---

## 第 5 步：下载 APK

1. 等那条运行记录变成绿色对勾后，点它进去
2. 页面往下拉到最底部，有一个 **Artifacts** 区域
3. 点 **kandejian-apk** 下载，得到一个 `kandejian-apk.zip`
4. 解压，里面就是 **`app-debug.apk`**（这就是安装包）

> 如果 **Artifacts** 是空的：说明编译失败了（红叉），看第 9 节。
> 下载链接需要登录 GitHub，用你刚才的账号就行。

---

## 第 6 步：装到老人的安卓手机上

推荐方式：**微信「文件传输助手」**。

1. 电脑微信打开「文件传输助手」，把 `app-debug.apk` 发过去
2. 老人手机微信里打开这个文件 → 右上角 **...** → **用其他应用打开** → 选择 **安装包安装程序** / **文件管理**
   - 微信有时会提示"不支持的文件类型"，就用数据线把 apk 拷到手机 `Download` 文件夹，
     再用手机自带「文件管理」打开
3. 手机会提示"禁止安装未知应用"：
   点 **设置** → 找到「微信」或「文件管理」→ 打开 **允许安装此来源的应用** → 返回 → 继续安装
4. 可能弹出「Play 保护机制」或「未经检测的应用」：
   点 **更多信息 / 仍要安装**（这是自己打包的 App，没有上架商店，属正常）
5. 安装完成，桌面出现绿色的「看得见」图标

> ✅ 检查点：桌面有「看得见」图标，能打开。

---

## 第 7 步：第一次打开 App，填一次服务器地址

App 需要知道你家的服务器网址（就是 README 第四步用 Cloudflare Tunnel 得到的那个 `https://xxxx.trycloudflare.com`）。

1. 打开「看得见」
2. 页面下方有 **服务器设置**，在输入框里填网址：
   - 公网：`https://xxxx.trycloudflare.com`
   - 只在同一个 WiFi 下用：`192.168.1.5:8787`（换成你电脑的局域网 IP）
3. 点一下空白处收起设置（会自动保存，以后不用再填）
4. 点绿色大按钮 **开始共享屏幕**
5. 系统弹窗「开始录制或投放屏幕」→ 点 **立即开始**（安卓 14 每次都要确认一次）
6. 允许麦克风
7. 屏幕出现 6 位数字 → 念给儿女

---

## 第 8 步：以后每次怎么用

- 老人：点桌面「看得见」→ 点绿色大按钮 → 「立即开始」→ 念数字
- 你（iPhone）：Safari 打开网址 → 输入数字 → 看屏幕、说话
- 结束：老人点红色 **停止共享**，或你点 **挂断**

可打印的步骤见 [老人端操作卡片.md](老人端操作卡片.md)。

---

## 第 9 步：出错了怎么办

| 现象 | 原因 / 解决 |
| --- | --- |
| Actions 页面空白，没有工作流 | `.github` 没传上去；按附录 A 手动建一个 |
| 运行记录是红叉 | 点进去 → 左边 **Build** 那一步 → 看日志最后 30 行。最常见是网络超时，点右上角 **Re-run all jobs** 重跑一次 |
| 日志里出现 `SDK location not found` | 工作流里的 Android SDK 步骤没跑成功，重跑；仍失败把日志发我 |
| 编译成功但 Artifacts 没有文件 | `upload-artifact` 步骤失败，检查日志里 `No files were found` 的路径 |
| 下载的 zip 解压后没有 apk | 你下的是源码包，不是 Artifacts；回到第 5 步 |
| 手机提示「应用未安装」 | 先卸载旧版本；检查手机剩余空间；有的手机需要在设置里关闭「纯净模式」（华为） |
| 安装后打开闪退 | 把手机型号 + 安卓版本发我，我看日志改 |
| 上传时提示超过 100 个文件 | 分两次传：先传 `android`，提交；再传其余，提交 |
| 仓库显示 "This repository is empty" | 上传没提交成功，重新走第 3 步 |

---

## 第 10 步：以后改了代码，怎么重新打包

1. 仓库首页 → **Add file** → **Upload files**
2. 拖入改动过的文件（路径要一致，GitHub 会覆盖旧文件）
3. **Commit changes**
4. 如果改的是 `android/` 里的东西，会自动重新编译；否则去 **Actions → Run workflow** 手动跑
5. 重新下载新的 Artifacts 安装包

---

## 附录 A：手动创建工作流文件（`.github` 没传上去时）

1. 仓库首页 → **Add file** → **Create new file**
2. 文件名输入：`.github/workflows/android.yml`（输入 `/` 会自动建文件夹）
3. 把下面内容整段粘贴进去：

```yaml
name: 构建安卓安装包

on:
  push:
    paths:
      - "android/**"
      - ".github/workflows/android.yml"
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - name: 取出代码
        uses: actions/checkout@v4

      - name: 安装 JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"

      - name: 准备 Android SDK
        uses: android-actions/setup-android@v3

      - name: 安装 Android 34 组件
        run: |
          yes | sdkmanager --licenses > /dev/null 2>&1 || true
          sdkmanager "platforms;android-34" "build-tools;34.0.0" "platform-tools"

      - name: 准备 Gradle 8.9
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: "8.9"

      - name: 编译 Debug APK
        working-directory: android
        run: gradle assembleDebug --no-daemon --stacktrace

      - name: 上传安装包
        uses: actions/upload-artifact@v4
        with:
          name: kandejian-apk
          path: android/app/build/outputs/apk/debug/*.apk
          if-no-files-found: error
          retention-days: 30
```

4. 点 **Commit changes** → 去 **Actions** 手动 **Run workflow**。

---

## 附录 B：常见英文按钮对照

| 英文 | 意思 |
| --- | --- |
| Sign up / Sign in | 注册 / 登录 |
| New repository | 新建仓库 |
| Create repository | 创建仓库 |
| uploading an existing file | 上传已有文件 |
| Commit changes | 提交修改（就是"确认上传"） |
| Actions | 自动化任务（编译在这里跑） |
| Run workflow | 手动运行一次 |
| Build / 构建安卓安装包 | 这个工作流的名字 |
| Artifacts | 产物（APK 在这里下载） |
| Re-run all jobs | 全部重跑 |
| Settings → Actions → General | 仓库的 Actions 开关 |

---

## 还有一条路（不想碰 GitHub 的话）

找一个装了 **Android Studio** 的朋友，把这个 `android/` 文件夹发给他，
用 Android Studio 打开 → 菜单 **Build → Build APK(s)**，2 分钟就能出一个 APK。
或者把代码发我，我改好后你自己用上面任意一种方式打包。
