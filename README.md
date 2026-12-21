# ZaDark Mod CuongTQ (Windows)

Phiên bản mở rộng cá nhân dành cho Zalo PC trên Windows, phát triển dựa trên mã nguồn và nền tảng của **[ncdai/zadark](https://github.com/ncdai/zadark)**.

## Nguồn gốc và Giấy phép

- Dự án gốc: **[ZaDark](https://github.com/ncdai/zadark)** của tác giả **ncdai** (giấy phép **Mozilla Public License 2.0 — MPL-2.0**).
- Kho mã nguồn này giữ nguyên phần lõi của ZaDark (`payload/zadark/`) và chỉ bổ sung thêm các tiện ích cá nhân theo nhu cầu sử dụng riêng, không dùng cho mục đích thương mại. Mọi bản quyền và công sức xây dựng nền tảng gốc đều thuộc về dự án ZaDark (`ncdai/zadark`).

## Tính năng chính

- **Bảng điều khiển gộp 2 tab (`ZaDark` và `Tiện ích`)**: toàn bộ cài đặt giao diện/riêng tư của ZaDark (chế độ Sáng/Tối/Hệ thống, Google Fonts, cỡ chữ, dịch tin nhắn, hình nền trò chuyện, ẩn nội dung/tên/ảnh đại diện, chặn trạng thái Đang soạn/Đã nhận/Đã xem, phím tắt) nằm chung trong một biểu tượng `Tiện ích` cùng các công cụ bổ sung.
- **Xem tin nhắn đã thu hồi**: lưu đệm cục bộ văn bản, ảnh và video trước khi bị thu hồi; làm sạch ký tự reaction thừa; nhấn vào ảnh hoặc video bị thu hồi để xem/phát lại bằng trình xem kiểu Zalo PC (zoom, xoay, tải xuống, sao chép ảnh).
- **Popup thông báo gọn**: hiển thị ảnh nhóm/hội thoại, tên nhóm sạch tiền tố, ưu tiên nhãn phân loại hoặc phân nhóm (`Cộng đồng`, `Nhóm`, `Cá nhân`, `Người lạ`) và che nội dung tin nhắn (`••••••`).
- **Tự động sao lưu và xuất dữ liệu**: sao lưu tin nhắn, ảnh, video và tệp đính kèm theo thư mục tự chọn; hỗ trợ xuất toàn bộ hội thoại (HTML, TXT, JSON, CSV) và gom dữ liệu rà việc từ nhiều hội thoại.
- **Ổn định trên Windows**: tự đồng bộ màu nền cửa sổ gốc Win32 với chủ đề ZaDark để tránh chớp trắng khi thu nhỏ/hiện Zalo, trì hoãn đọc cookie `persist:zalo` sau khi Zalo mở xong cơ sở dữ liệu tránh phải quét QR lại khi khởi động.
- **Bộ cài đặt và gỡ cài đặt một chạm**: tự nhận diện phiên bản Zalo mới nhất, đóng gói `app.asar` (có hiển thị tiến trình từng dòng), tự động đóng Zalo khi áp dụng và mở lại sau khi cài đặt, cập nhật hoặc gỡ bỏ; tích hợp sẵn ZaDark 26.4 khi Zalo chưa có và tự động dùng engine `.NET` nếu máy không cài Node.js.

## Cấu trúc thư mục

```text
ZaDark CuongTQ/
├── Quan-Ly-ZaDark-CuongTQ.cmd   # Tệp duy nhất: menu Cài đặt / Gỡ cài đặt / Kiểm tra
├── scripts/
│   ├── Install.ps1              # Xử lý cài đặt, gỡ cài đặt và hiển thị tiến trình từng dòng
│   └── asar-patch.js            # Hỗ trợ đọc và đóng gói tệp app.asar
├── payload/
│   ├── zadark/                  # Lõi ZaDark 26.4 gốc (ncdai/zadark)
│   ├── zadark-custom-main.js    # Main process: popup gọn, bộ đệm thu hồi, sao lưu
│   ├── zadark-custom.js         # Renderer: bắt tin nhắn nền, xem thu hồi, bảng 2 tab
│   ├── zadark-custom.css        # Giao diện CSS & trình xem ảnh/video
│   ├── zadark-compact-preload.js
│   └── zadark-work-export.js    # Xuất dữ liệu rà việc
├── docs/
│   └── Huong-dan.txt            # Hướng dẫn cài đặt và sử dụng chi tiết
├── LICENSE                      # Giấy phép MPL-2.0
└── README.md
```

## Cài đặt và Gỡ cài đặt

1. Tải mã nguồn hoặc giải nén toàn bộ tệp `.zip` (**Extract All...**) ra một thư mục riêng, giữ nguyên `scripts/` và `payload/`. Không bấm chạy trực tiếp bên trong cửa sổ xem trước `.zip`.
2. Bấm đúp `Quan-Ly-ZaDark-CuongTQ.cmd` để mở menu chọn `1` (Cài đặt / Cập nhật), `2` (Gỡ Tiện ích CuongTQ, giữ lại ZaDark gốc), `3` (Gỡ tất cả gồm cả ZaDark gốc) hoặc `4` (Kiểm tra trạng thái). Bộ cài tự động đóng Zalo khi áp dụng thay đổi và mở lại sau khi xong; dữ liệu sao lưu hội thoại luôn được giữ nguyên.
3. Hỗ trợ chạy trực tiếp từ dòng lệnh: `Quan-Ly-ZaDark-CuongTQ.cmd --install`, `Quan-Ly-ZaDark-CuongTQ.cmd --uninstall`, `Quan-Ly-ZaDark-CuongTQ.cmd --uninstall-all`, `Quan-Ly-ZaDark-CuongTQ.cmd --check`.
