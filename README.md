# BỐI STORE

Ứng dụng Desktop (Electron + React + TypeScript) giúp quản lý **nhiều instance Zalo PC** trên cùng một cửa sổ, mỗi instance có thư mục profile và proxy riêng, và được **nhúng trực tiếp vào khung chính của tool** để thao tác như cửa sổ Zalo PC thật.

## Tính năng chính

- Quản lý nhiều instance Zalo PC (thêm / sửa / xóa / dựng lại bản portable), tự dò bản Zalo PC đang cài mới nhất hoặc chọn thủ công.
- Mỗi instance dùng thư mục profile riêng `%APPDATA%\ZaloData_ZPC_<id>` (truyền qua biến môi trường `ZPCP`), không đụng profile Zalo PC thật `%APPDATA%\ZaloData`.
- Proxy riêng cho từng instance: HTTP hoặc SOCKS5, có hoặc không có tài khoản/mật khẩu. Tool chạy cầu nối proxy nội bộ `127.0.0.1:<cổng ngẫu nhiên>` để Zalo PC đi qua proxy đúng xác thực; cầu nối tắt khi instance dừng.
- Cửa sổ Zalo PC được nhúng native vào khung chính của tool bằng helper Win32 `zaloPcWindowHost.exe` (`electron/zaloPcWindowHost.cs`, tự build cùng `npm run build`). Chuột, bàn phím, kéo thả, paste hoạt động như cửa sổ thật; không có cửa sổ Zalo rời trên desktop/taskbar khi đang xem.
- Nút **Đóng** ở thanh trên chỉ ẩn khung — Zalo PC vẫn chạy và mở lại từ danh sách **Zalo PC** ở thanh bên. Khi mở hộp thoại quản lý/cài đặt, cửa sổ Zalo PC tạm ẩn khỏi giao diện quản trị nhưng vẫn chạy nền để Portal LAN tiếp tục xem được.
- **Nhân viên & Portal LAN cho Zalo PC:** quản trị viên tạo tài khoản nhân viên, gán từng instance Zalo PC và bật portal trong **Cài đặt**. Nhân viên mở địa chỉ LAN (vd. `http://<IP-máy-admin>:8686`) bằng trình duyệt để xem và thao tác trực tiếp các Zalo PC đang chạy được giao (chuột, kéo thả, cuộn, gõ tiếng Việt, dán nội dung). Portal không lộ proxy/mật khẩu proxy.
- **Ca làm việc nhân viên:** tự ghi giờ vào ca khi nhân viên đăng nhập portal (hiển thị “Vào ca lúc HH:mm:ss” trên portal), tự ghi giờ ra ca khi đăng xuất / hết phiên / tài khoản bị khóa hoặc xóa / portal dừng. Quản trị viên xem ai đang trong ca, giờ vào–ra ca, thời lượng và lịch sử ca trong **Nhân viên & Portal**.
- **Thông báo tin nhắn mới & cảnh báo miss 15 phút:** khi khách hàng nhắn tin tới Zalo PC đang chạy, portal của nhân viên được gán hiện toast, âm thanh, chuông đếm chưa xem và danh sách tin nhắn khách. Nếu quá 15 phút chưa có thao tác trả lời nào từ portal trên instance đó, quản trị viên nhận cảnh báo (toast cố định, âm thanh, thông báo Windows, chuông/badge) và có thể đánh dấu đã xử lý.
- Dừng instance hoặc thoát app sẽ đóng cửa sổ nhúng, dừng tiến trình Zalo PC và cầu nối proxy liên quan.
- Thu nhỏ chạy ngầm dưới khay hệ thống (System Tray) khi bấm dấu X.

## Nhân viên & Portal LAN

1. Mở **Nhân viên & Portal** ở thanh bên (hoặc ở màn hình chào), bấm **Thêm nhân viên**, đặt tên đăng nhập/mật khẩu và tick các Zalo PC cần giao.
2. Vào **Cài đặt**, bật **Portal LAN**, chọn cổng (mặc định `8686`) và lưu. Ứng dụng hiển thị các địa chỉ LAN để nhân viên mở bằng trình duyệt.
3. Trong portal, nhân viên chỉ thấy các Zalo PC được gán và chỉ xem/thao tác được khi instance đó đang chạy. Có thể khóa tài khoản, bỏ gán hoặc xóa nhân viên bất cứ lúc nào — lượt xem đang mở sẽ bị ngắt ngay.
4. Kỹ thuật: helper Win32 giữ cửa sổ Zalo PC hiển thị trong một cửa sổ host offscreen khi không mở trong khung quản trị, chụp ảnh bằng `PrintWindow` và gửi chuột/phím/text qua `PostMessage` (không dùng Zalo Web hay remote debugging của Chromium). Ảnh JPEG được truyền qua WebSocket tới trình duyệt nhân viên.

### Ca làm việc

- Lần đăng nhập đầu tiên của nhân viên tạo một ca (`checkInAt`); nếu nhân viên mở portal trên nhiều trình duyệt/thiết bị thì dùng chung ca đang mở. Ca chỉ kết thúc khi phiên cuối cùng của nhân viên đăng xuất hoặc hết hạn.
- Portal hiển thị **Vào ca lúc HH:mm:ss** ở thanh trên; sau khi bấm **Đăng xuất**, màn hình đăng nhập hiện **Đã ghi giờ ra ca lúc …**.
- Lý do kết thúc ca được lưu lại: đăng xuất, hết phiên đăng nhập (12 giờ), tài khoản bị khóa/xóa, portal dừng, thoát app.
- Trong **Nhân viên & Portal**, mục **Ca làm việc** liệt kê nhân viên đang trong ca (kèm thời lượng) và 12 ca gần nhất; từng nhân viên cũng hiển thị “Trong ca từ …” hoặc “Chưa vào ca”.

### Thông báo tin nhắn mới & cảnh báo miss 15 phút

- **Phát hiện tin nhắn mới:** Zalo PC hiển thị tin nhắn khách hàng qua cửa sổ thông báo riêng (`znotification`, ~352×82, luôn nổi, bỏ qua taskbar). Tool chạy portable với cờ `--force-renderer-accessibility` và helper Win32 đọc tên người gửi + nội dung từ cửa sổ đó bằng UI Automation (Windows), sau đó gửi sự kiện về ứng dụng.
- **Trên portal nhân viên:** khi có tin nhắn mới từ khách trên instance được gán, nhân viên nghe âm thanh, thấy toast, chuông có badge số chưa xem, danh sách tin nhắn (kèm thời gian nhận, hạn xử lý còn lại, trạng thái quá hạn) và tiêu đề tab đổi thành `(n) Tin nhắn mới …`. Bấm vào một thông báo để mở đúng instance; nút **Đã xem** đánh dấu tất cả đã đọc (lưu theo tài khoản trên trình duyệt).
- **Cảnh báo quản trị viên:** mỗi tin nhắn khách tạo một cảnh báo `pending` (gộp theo khách hàng trên cùng instance khi chưa xử lý, giữ nguyên mốc nhận đầu tiên). Quá **15 phút** kể từ lúc nhận mà chưa có thao tác gõ phím/nhập chữ nào của nhân viên gửi tới instance qua portal thì cảnh báo chuyển `missed`: quản trị viên nhận toast cố định (kèm nút **Đã xử lý**), âm thanh, thông báo Windows (nếu hệ thống cho phép), chuông **Cảnh báo** trên thanh trên/thanh bên và danh sách chi tiết trong modal **Cảnh báo tin nhắn**.
- **Tự đóng cảnh báo:** khi nhân viên gõ phím hoặc nhập chữ gửi tới instance qua portal (lý do `staff-input`); quản trị viên bấm **Đã xử lý** (lý do `admin`); instance dừng/bị xóa hoặc portal dừng sẽ đóng cảnh báo `pending` và giữ cảnh báo `missed` cho tới khi quản trị viên xác nhận. Lịch sử cảnh báo đã xử lý gần đây vẫn xem được trong modal.
- **Lưu ý để phát hiện tin nhắn:** cần bật thông báo Zalo PC cho các hội thoại khách hàng và không bật chế độ **Không làm phiền** / tắt thông báo của Zalo; instance phải được mở bằng tool này (bản portable có cờ accessibility) và đang chạy. Nếu Zalo không hiện cửa sổ thông báo (đang mở đúng hội thoại đó, thông báo bị gộp/ẩn hoặc phiên bản Zalo đổi giao diện thông báo), tool có thể không phát hiện được tin mới.
- Nếu nhân viên trả lời trực tiếp trên cửa sổ quản trị của tool (không qua portal) thì cảnh báo không tự đóng — quản trị viên bấm **Đã xử lý**.
- Khi chạy thử có thể đổi ngưỡng cảnh báo bằng biến môi trường `ZPC_MISS_THRESHOLD_MS` (mili giây, mặc định `900000` = 15 phút).

## Ứng dụng nhân viên (Staff Client)

- `staff-client/` là vỏ Electron nhỏ chỉ mở portal nhân viên trên máy chủ; không chứa Zalo PC, proxy, store hay quyền quản trị. Mặc định trỏ tới `https://zalo-hub-247.duckdns.org`; có thể đổi địa chỉ trong menu **Ứng dụng → Đổi địa chỉ máy chủ...** hoặc màn hình khi không kết nối được (lưu tại `%APPDATA%\ZaloMultiChatStaff\staff-client-config.json`). Mất kết nối sẽ tự thử lại mỗi 10 giây.
- Khi portal trên máy chủ được cập nhật (`index.html`, `app.js`, `style.css`), ứng dụng tự tải lại giao diện trong khoảng 60 giây mà không cần cài lại (đổi chu kỳ bằng `ZPC_STAFF_PORTAL_CHECK_MS`, tối thiểu 10000).
- Bản cài đặt tự kiểm tra bản mới qua GitHub Releases của repo `Thien-VNPT-CGO/zalo-hoock-247` (`electron-updater`), tự tải ngầm và hỏi khởi động lại (nếu chọn **Để sau** sẽ cài khi thoát app). Luồng phát hành tự động: tăng `version` trong `package.json`, commit/push, rồi tạo và push tag `staff-v<version>` (vd. `staff-v1.0.2`). GitHub Actions (`.github/workflows/release-staff.yml`) sẽ tự build bằng `npm run dist:staff`, kiểm tra tag khớp version và tạo GitHub Release (Latest) kèm `ZaloMultiChat-NhanVien-Setup.exe`, `.blockmap`, `latest.yml`. Chỉ dùng Releases cho bản nhân viên (bản admin `npm run dist` không đưa lên cùng mục latest). Có thể chạy thủ công workflow **Publish Staff Client** trong tab Actions.
- Chia sẻ cho nhân viên: chỉ gửi file `release-staff\ZaloMultiChat-NhanVien-Setup.exe` (hoặc link GitHub Releases); không gửi bản admin trong `release/`. Chưa ký số nên Windows SmartScreen có thể cảnh báo khi cài.

## Tự động cập nhật bản admin

- Bản cài admin kiểm tra bản mới khi mở app và mỗi 30 phút, tải ngầm rồi hỏi khởi động lại; chọn **Để sau** sẽ cài khi thoát hẳn app.
- Phát hành: tăng `version` trong `package.json`, commit/push, rồi tạo và push tag `admin-v<version>`. Workflow `release-admin.yml` đưa file cài lên release `admin-latest` (không đánh dấu Latest, vì mục Latest dành cho bản nhân viên).

## Triển khai HTTPS qua VPS (`https://zalo-hub-247.duckdns.org`)

- **Kiến trúc:** máy Windows chạy tool admin + portal cổng `8686` → `scripts/start-tunnel.ps1` giữ SSH reverse tunnel (`ssh -R 127.0.0.1:8686:127.0.0.1:8686`) lên VPS `root@103.167.89.125` (khóa `%USERPROFILE%\.ssh\umbomilk_vps`) → nginx trên VPS kết thúc HTTPS (Let's Encrypt) và proxy về `127.0.0.1:8686`, hỗ trợ WebSocket/stream.
- **Tự chạy & tự nối lại:** script đã đăng ký trong `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` với tên `ZaloHubVpsTunnel` (tự chạy khi đăng nhập Windows, tự reconnect sau 5 giây khi mạng rơi/VPS restart, chỉ 1 tiến trình nhờ mutex). Log tại `%LOCALAPPDATA%\ZaloHub\tunnel.log`. Chạy tay: `powershell -ExecutionPolicy Bypass -File scripts\start-tunnel.ps1`.
- **Phía VPS:** cấu hình nginx mẫu ở `deploy/nginx/zalo-hub-247.duckdns.org.conf` (đặt tại `/etc/nginx/sites-available/zalo-hub`, symlink sang `sites-enabled`). Chứng chỉ Let's Encrypt có hạn 90 ngày, `certbot.timer` tự gia hạn; hook `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh` reload nginx sau khi gia hạn. SSH server đã bật keepalive (`ClientAliveInterval 30`, `ClientAliveCountMax 3`) để dọn tunnel chết.
- **Lưu ý:** portal trên máy Windows phải đang bật cổng `8686`, nếu không HTTPS sẽ trả `502 Bad Gateway`. Ảnh `/logo.png` hiện được nginx phục vụ trực tiếp từ `/var/www/zalo-hub-logo.png` (vì bản admin đang chạy có thể là bản cũ chưa có route logo); khi cập nhật logo cần copy lại file này, hoặc bỏ `location = /logo.png` khi bản admin mới đã chạy.

## Cách chạy

```powershell
# Chạy bản sản xuất đã build
npm start

# Hoặc chạy chế độ phát triển (hot-reload giao diện)
npm run dev

# Đóng gói ra file cài đặt Windows (.exe) trong thư mục release/
npm run dist

# Ứng dụng nhân viên: chạy dev / build thử / đóng gói bản cài
npm run start:staff
npm run dist:staff:dir
npm run dist:staff
```

## Dữ liệu & bản portable

- Cấu hình instance/proxy (kể cả tài khoản/mật khẩu proxy), tùy chọn app, tài khoản nhân viên, lịch sử ca làm việc (tối đa ~800 ca) và cảnh báo tin nhắn (tối đa ~250 cảnh báo đã xử lý) lưu tại `%APPDATA%\ZaloMultiChat\zalo-multi-chat-store.json`. Store cũ không có các mục mới vẫn đọc bình thường và giữ nguyên instance Zalo PC.
- Bản portable Zalo PC dựng tại `<userData>\zalo-pc-portable`, dùng chung cho mọi instance; chỉ sửa bản sao trong thư mục dữ liệu, không sửa bản cài Zalo PC thật.
- Profile từng instance nằm tại `%APPDATA%\ZaloData_ZPC_<8 ký tự>`; xóa instance sẽ xóa profile tương ứng.

## Lưu ý & giới hạn

- **Cảnh báo proxy:** Zalo PC có cơ chế dự phòng `direct://`; nếu proxy/cầu nối lỗi hoặc sai xác thực, Zalo có thể ra Internet trực tiếp bằng IP thật. Cuộc gọi/video, lưu lượng UDP hoặc tiến trình native cũng có thể không qua proxy. Nên kiểm tra IP/proxy trước khi dùng cho nick quan trọng.
- Không sửa/xóa instance hoặc dựng lại bản portable khi instance đang chạy.
- Phụ thuộc phiên bản Zalo PC (đã thử với 26.12.10); Zalo PC cập nhật có thể làm bản portable lỗi thời hoặc không patch được.
- Khi cửa sổ Zalo PC đang nhúng, cửa sổ đó không còn là cửa sổ rời/taskbar; muốn đóng hẳn hãy bấm **Dừng** hoặc thoát app.
- **Portal LAN truyền qua HTTP thường (không mã hóa)** và không có HTTPS; chỉ dùng trong mạng nội bộ tin cậy. Mật khẩu nhân viên được băm bằng scrypt và cookie phiên là `HttpOnly`; phiên tự hết hạn sau 12 giờ hoặc khi tài khoản bị khóa/xóa.
- Chất lượng portal phụ thuộc cửa sổ Zalo PC đang vẽ được (instance phải đang chạy); ảnh có thể hơi mờ do nén JPEG và tốc độ làm mới khoảng 5–7 khung/giây trên mạng LAN.
- Phát hiện tin nhắn mới phụ thuộc cửa sổ thông báo của Zalo PC (UI Automation + `--force-renderer-accessibility`), không đọc trực tiếp cơ sở dữ liệu mã hóa của Zalo và không dùng Zalo Web. Instance đang chạy từ bản cũ cần được dừng rồi mở lại để nhận cờ accessibility; nếu tắt thông báo Zalo hoặc Zalo đổi cơ chế thông báo, cảnh báo miss có thể không hoạt động.
- Âm thanh cảnh báo trên portal/admin phụ thuộc chính sách tự động phát của trình duyệt/Electron (thường phát sau lần bấm chuột đầu tiên).
- Tính năng nhúng cửa sổ native, phát hiện thông báo Zalo và Portal LAN chỉ hỗ trợ Windows.
