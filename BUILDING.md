# 日页构建与验证

## Windows

保留 Electron 44.7.2 官方 x64 运行时。执行：

```sh
npm ci
python3 scripts/get-runtime.py .runtime win32
python3 scripts/package.py
```

Windows 运行包使用官方 ZIP。`Riye.exe` 只替换图标和产品版本资源；构建时重新读取 PE 资源验证图标，并逐节校验所有非资源区段字节。其余运行时文件流式复制并复核尺寸与 CRC。程序 EXE 的校验值与原 Electron EXE 不同，不沿用原文件的数字签名。应用数据位于用户数据目录，与解压的软件目录分开。

图标资源位于 `renderer/icon.png`、`desktop/icon.ico` 和 `android/src/res/drawable-nodpi/`。Android 使用独立前景层及背景色提供自适应图标，主体保留在安全区内，支持圆形及圆角方形桌面遮罩。

## Android

需要 Node.js、npm、Python 3 和 JDK 17（包含 javac 编译模块、keytool）。首次执行：

```sh
cd mobile
npm ci
cd ..
python3 android/tools/bootstrap.py
python3 android/build.py
```

`bootstrap.py` 通过 Google 官方仓库元数据下载 Android API 36、Build Tools 36.0.0、Platform Tools，并核对校验和；JVM 依赖从 Maven Central 获取并校验。Java 源码、资源和 manifest 位于 `android/src/`；移动适配器位于 `mobile/`；数据模型和 WebDAV 协议复用 `core/`。

安卓本地文件保存在应用私有 `files/data-v1`；WebView 只加载包内资源。网络请求使用原生 OkHttp，密码使用 AndroidKeyStore AES-GCM。本地数据与 Windows 的记录/原图格式一致。

本仓库已对应现有应用，构建前必须恢复此前保留的 `android/.private/` 安装更新签名。没有签名时构建会停止；只有从未安装过的全新项目首次生成签名才使用 `python3 android/build.py --new-signing-key`。**为同一已安装应用发布更新，必须恢复此前保留的签名和密码，不要另生成一个新签名。** 签名不在源码包里，另存于“日页-Android更新签名备份.zip”；恢复该包内文件到 `android/.private/` 后构建。禁止提交或公开该目录。

完整签名备份应保存在源码目录之外的独立保管目录，构建时只复制出工作副本。更换开发目录或清理构建产物不会带走独立备份；新工作区缺少签名时，应先查找保管副本，不要据此认定签名已丢失。

Windows构建会使用`.exe`版SDK工具、当前Python解释器和UTF-8源码。已有Android SDK可通过`ANDROID_SDK_ROOT`指定；须包含API 36与Build Tools 36.0.0。项目内`android/.tools/sdk-extracted/`的已校验工具优先使用，Windows和Linux的安卓构建采用同一份Java与共享界面源码。

输出为 `dist/Riye-Android-v0.1.10.apk`。安装包面向 Android 8.0 及以上，target API 36，无本机 CPU 库，适用于 Redmi 的 ARM64 设备。只申请 INTERNET 权限；图片和备份使用系统文档选择器。

## 自动验证

```sh
npm test
PLAYWRIGHT_MODULE=<playwright路径> node tests/ui.cjs
PLAYWRIGHT_MODULE=<playwright路径> node tests/conflict-ui.cjs
PLAYWRIGHT_MODULE=<playwright路径> node tests/mobile-ui.cjs
PLAYWRIGHT_MODULE=<playwright路径> node tests/organize-ui.cjs
PLAYWRIGHT_MODULE=<playwright路径> node tests/history-ui.cjs
PLAYWRIGHT_MODULE=<playwright路径> node tests/manual-save-ui.cjs
```

UI 检查需要 `.runtime/linux/electron`，可通过 `scripts/get-runtime.py` 获取，启动使用无界面模式。移动 UI 检查使用 Electron 内的原生接口替身，验证共享移动 bundle，不替代真实安卓运行测试。

Windows 可通过 `ELECTRON_BINARY` 指定对应 Electron 可执行文件。测试使用独立数据目录和隐藏离屏窗口，不读取真实日记。0.1.5已在Windows Electron环境通过电脑与手机界面、历史恢复、冲突与整理回归检查；Android APK已用原更新签名构建并通过签名、版本与资源检查，另通过Java私有文件与备份测试，尚未完成真实手机安装运行验证。

安卓文件适配器的 JVM 检查：

```sh
java --module jdk.compiler/com.sun.tools.javac.Main -classpath android/.tools/json-test.jar -d android/build/qa-disk android/src/java/dev/riye/app/Disk.java android/tests/DiskTest.java
java -classpath android/build/qa-disk:android/.tools/json-test.jar DiskTest android/build/java-backup-fixture.zip
```

可选的真实 Android 16 模拟器检查：

```sh
python3 android/tools/emulator_setup.py
python3 android/tools/native_qa.py
```

上述脚本针对 Linux 环境。0.1.9 在 Windows 主机的独立 Android 16 模拟器中另行验证过启动、覆盖安装和本机模拟 WebDAV，详见下方记录。

模拟器检查把正式 APK 与独立测试 APK 装入临时模拟设备。它测试 WebView、原生文件、KeyStore 和 OkHttp/WebDAV。测试桥只在独立测试 APK 的运行期间添加，正式 APK 不包含测试入口。

只更新源码包：

```sh
python3 scripts/package.py --source-only
```

## 发布限制

暂无应用自动更新或 Android 后台同步；手机手动前台同步。每张照片上限 50 MB，完整备份总量上限 1 GB。当前全量记录和图片保存在各端；超大长期数据集的分页未实现；0.1.7 提供历史与草稿清理。


## 0.1.4 发布流程

主分支的专用工作流重新构建并验证 Windows 和源码包。Android 安装包由持有原更新签名的构建主机预先签名，上传为未加入源码树的公开 Git blob；`releases/0.1.4.json` 固定二进制哈希及全部应用构建输入。工作流逐字节比对 APK 中的共享界面资源和当前构建、校验 classes.dex，并核对所有发布附件的 SHA-256 后发布试用版。更新私钥与密码不会上传 GitHub。

工作流仅处理 0.1.4，已有标签必须指向当前提交；已公开版本只检查，不覆盖附件。发布脚本可用 `python3 scripts/publish_014.py --verify-only` 离线核对本地构建，不创建标签或发布。

## 手动历史保存

0.1.6 起，普通编辑以草稿保存。只有 Ctrl+S、“保存版本”或明确恢复历史时确认保存点。原 schema 1 记录字节格式保持不变，保存点另存于数据目录的 checkpoints/，按依赖顺序在 WebDAV 同名目录中同步。完整备份将保存点写入 manifest.json 的可选 history 数组，安卓原生流式 ZIP 保留同一字段。旧版继续读取原记录，建议所有设备一起升级以显示手动保存点。

## 历史保留与启动验证（0.1.7）

`node tests/retention-ui.cjs` 使用独立测试目录和 WebDAV 服务验证电脑、安卓适配界面的空间查询、预览、取消和清理，并以 6,000 份虚构记录检查一次批量启动读取。真实 Android 的原生批量读取由 DiskTest 检查，电脑中的适配界面计时不等同于实体手机耗时。

`core/retention.cjs` 保留当前头、冲突头和期限内可见版本，用不可变清理事件保留被移除版本的关联编号。原始存活版本字节保持不变，实际图计算解析已清理的父版本；首次记录时间单独保留。各端先接收清理索引，再交换记录。旧事件及关联编号仍占少量元数据空间，正文体积不再随自动保存次数无限积累。

先校验清理事件，再删除正文和对应历史标记。待上传清理事件以 retention-pending.json 保存，失败或进程重启后修复不完整上传，遇到有效但不同的远端事件拒绝覆盖。首次清理升级 info.json 至 schema 2 阻止旧客户端读取断开的原始关联。完整备份同步升级 schema 2，并在 manifest.retention 保留索引；未启用清理时仍生成 schema 1 备份。

清理不移除原图、固定计划或 NAS 快照。本机配置、日记、retention.json、retention-pending.json 和 retentions/ 都属于私有数据，不提交到源码或发布附件。

## 安卓启动索引（0.1.9）

应用私有目录中的 `startup-v1.idx` 保存已校验版本的文件大小、修改时间、版本关系、设备和时间等元数据、非空标志及图片编号，不含正文。索引使用 CRC32 检测意外损坏并以临时文件原子替换。每次启动以原目录为准，重新读取新增、变化、无效的条目，剔除已移除的条目。索引损坏或未写入时从原记录分批重建。原始文件仍用于同步、恢复和完整备份。新索引不进备份、云端或源码包。

`node --test tests/mobile-index.test.cjs` 覆盖重建、增量读取、损坏、冲突、备份、清理后的父版本和双端同步。先运行 `node mobile/build.cjs` 再运行 `node tests/retention-ui.cjs`，以 6,000 条虚构历史检验首次建索引及三次重启，检查重启未重新读取旧正文。`DiskTest` 验证校验失败、读取边界、分批读取、原图及流式备份。

Android 16 x86_64 模拟器使用同一份 1,000 天、6,001 个版本、100 个手动保存点的模拟数据。每次结束应用进程，从启动 Activity 到页面首次可检测到日记输入框计时，剔除首次建索引，两个版本各 5 次。0.1.8 中位数 1,343 ms，0.1.9 中位数 718 ms，升级后首次建索引 2,160 ms。离线新增版本重启后，复用 6,001 条、补读 1 条。设备实际表现受存储和 WebView 影响。

## 记事本（0.1.8）

便签使用 `memo:<uuid>` 实体，标题、正文、置顶状态随不可变版本保存，不参与日期或计划计算；复用本地文件、历史保存点和清理索引。同步时在发布新类型记录前升级目录格式到 schema 3，保留 schema 1/2 的读入支持。含便签的备份 manifest 使用 schema 3；Windows 与 Android 共用 manifest 构造。多次清理事件按整体校验应用，解决分次应用时临时缺少因果父版本的问题。`node tests/memos-ui.cjs` 可验证两端界面、离线录入、置顶、搜索、手动历史、模拟同步、删除及恢复。
