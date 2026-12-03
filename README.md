# XTMail — Website & Telegram Bot

Hệ thống đọc email **Hotmail / Outlook / Live** tốc độ cao xây dựng trên **Node.js + Express**, kết hợp đồng thời **Website XTMail (3 cột Trắng – Đen)** và **Telegram Bot** trên cùng một kho dữ liệu mã hóa thống nhất, triển khai miễn phí trên **Render** + **Upstash Redis**.

---

## Luồng hoạt động chính

### 1. Import 1 lần — Nhận tất cả (Không cần gán ID)
- Mọi tài khoản được import trên **Website XTMail** hoặc trong **Telegram Bot** đều lưu chung vào một kho dữ liệu mã hóa thống nhất — **không cần nhận hoặc gán sẵn Telegram User ID**.
- Các tài khoản đã import từ trước tự động được giữ nguyên và đồng bộ chung, không cần import lại.

### 2. Dán Token Import trực tiếp ngay trong Telegram Bot (Không cần ra Web)
- Trong khung chat riêng tư với Bot, người dùng có thể:
  - **Dán trực tiếp 1 hoặc nhiều dòng token** theo định dạng `email|password|refresh_token|client_id` (hoặc gửi file `.txt` / `.csv` trực tiếp vào chat).
  - Hệ thống tự động import ngay lập tức và báo cáo chi tiết số lượng **Thành công**, **Trùng lặp**, **Thất bại**.
  - Nếu dán 1 tài khoản hợp lệ, Bot hiển thị luôn nút **`📥 Inbox`**, **`🛡️ Junk Mail`**, **`🔄 Làm mới`**, **`⬅️ Quay lại`** ngay dưới kết quả để đọc thư tức thì.

### 3. Tra cứu nhanh hòm thư theo địa chỉ Email
- Trên **Telegram Bot**: Chỉ cần gửi trực tiếp **địa chỉ email** (ví dụ: `example@outlook.com`) vào khung chat để mở ngay **Inbox / Junk Mail**, phân trang 5 email mới nhất, đọc chi tiết nội dung và tự động trích xuất **mã OTP**.
- Trên **Website XTMail**: Hỗ trợ danh sách tài khoản đã lưu, đường dẫn trực tiếp `/:email`, tự động làm mới 5 giây và giao diện sáng/tối.

### 4. Lưu trữ bền vững & Đa ngôn ngữ
- Kho dữ liệu mã hóa **AES-256-GCM** đồng bộ trực tiếp với **Upstash Redis REST miễn phí**, có cơ chế kiểm tra kết quả ghi và rollback an toàn nếu kết nối Redis lỗi.
- Cả Website và Telegram Bot đều hỗ trợ đầy đủ **Tiếng Việt (`vi`)**, **Tiếng Anh (`en`)**, và **Tiếng Bồ Đào Nha Brazil (`pt-BR`)**.

---

## Biến môi trường (`.env`)

```bash
cp .env.example .env
```

| Biến môi trường | Mô tả |
| --------------- | ----- |
| `APP_MODE` | `both` (mặc định: chạy cả Website + Bot), `web`, hoặc `bot` |
| `PUBLIC_URL` | Địa chỉ HTTPS của ứng dụng (trên Render tự nhận diện `RENDER_EXTERNAL_URL`) |
| `STORAGE_SECRET` | Khóa bí mật `>= 32` ký tự để mã hóa `AES-256-GCM` & ký phiên |
| `ADMIN_PASSWORD` | *(Tùy chọn)* Mật khẩu bảo vệ Website XTMail khi cần giới hạn truy cập web |
| `TELEGRAM_BOT_TOKEN` | HTTP API Token lấy từ `@BotFather` |
| `TELEGRAM_BOT_USERNAME` | Username của bot (không có `@`) |
| `TELEGRAM_WEBHOOK_SECRET` | Chuỗi bí mật xác thực header `X-Telegram-Bot-Api-Secret-Token` |
| `TELEGRAM_MODE` | `webhook` (cho Render/HTTPS) hoặc `polling` (khi chạy trên máy cá nhân) |
| `UPSTASH_REDIS_REST_URL` | URL Upstash Redis REST giúp giữ nguyên dữ liệu khi restart/redeploy |
| `UPSTASH_REDIS_REST_TOKEN` | Token Upstash Redis REST (Read-Write) |

---

## Chạy Local & Kiểm thử

```bash
npm install
npm start
npm test
```

## Lưu ý vận hành trên Render Free
- **Giữ cố định `STORAGE_SECRET`**: Mọi token lưu trên Upstash Redis được mã hóa bằng `STORAGE_SECRET`. Không thay đổi giá trị biến này sau khi đã import dữ liệu.
- **Trạng thái ngủ (Cold Start)**: Gói miễn phí của Render tạm ngủ sau 15 phút không có truy cập; có thể cấu hình cron miễn phí gọi `GET /api/health` mỗi 10–14 phút nếu cần phản hồi tức thì 24/7.
