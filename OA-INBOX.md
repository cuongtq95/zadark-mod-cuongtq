# Nhập sự kiện OA từ máy chủ doanh nghiệp

Đây là hợp đồng tệp nội bộ của CuongTQ. Dữ liệu webhook gốc không được đưa thẳng vào thư mục này.

## Điều kiện để kết nối thật

1. Kiểm tra quyền quản trị [nhóm GMF](https://oa.zalo.me/home/documents/guides/quan-ly-nhom-gmf_1954166378348758227) và [cấp quyền ứng dụng OA](https://oa.zalo.me/home/documents/guides/Khoi-tao-ung-dung-va-cap-quyen_117071366476220195). Xác nhận loại sự kiện mà OA của bạn thực sự nhận được.
2. Máy chủ doanh nghiệp phải nhận và xác thực webhook theo hướng dẫn Zalo, kiểm tra OA và danh sách nhóm được phép lưu, rồi xuất tệp dưới đây. Với tin gửi đi, cần bản ghi gửi thành công từ dịch vụ gửi của OA hoặc sự kiện gửi đi đã xác nhận. Không suy luận chiều tin từ tên.
3. Chỉ cho phép máy chủ tin cậy ghi vào thư mục. Chương trình đọc tệp không xác thực nguồn thay máy chủ. Không ghi access token, khóa bí mật, URL tạm hoặc dữ liệu không cần thiết vào tệp. Không mở cổng mạng trên máy người dùng.

## Ví dụ dữ liệu mô phỏng

Mỗi sự kiện là một tệp JSON UTF-8 có tên riêng, ví dụ event-001.zdc.json. Tạo tệp tạm rồi đổi tên sau khi ghi xong.

```json
{
  "schema": "cuongtq.oa.v1",
  "oaId": "oa_demo",
  "groupId": "shop_01",
  "groupName": "Shop",
  "messageId": "msg_001",
  "direction": "in",
  "sender": "An",
  "timestamp": 1797728400000,
  "text": "Tin mẫu"
}
```

- Các ID là chuỗi gồm 1–128 chữ cái ASCII, chữ số, gạch dưới hoặc gạch ngang. Quy ước timestamp là mili giây Unix. Giá trị in chỉ tin vào, out chỉ tin do OA gửi. Trong gói rà việc, fromMe cho nguồn oa chỉ tài khoản OA, không nhận diện nhân viên cụ thể.
- Nếu đính kèm, thêm trường attachment, ví dụ msg_001.mp4. Máy chủ phải ghi xong tệp vào cùng thư mục trước khi công bố JSON. Dùng tên tệp riêng chỉ gồm chữ số, chữ cái ASCII, gạch dưới hoặc gạch ngang và phần mở rộng jpg, jpeg, png hoặc mp4. Một sự kiện hỗ trợ một tệp. Không nhận đường dẫn hoặc URL.
- Mã OA và mã nhóm xác định kho. Mã tin xác định bản ghi trong kho. Bản gửi lại cùng dữ liệu không tạo dòng trùng. Tệp lỗi hoặc xung đột được giữ nguyên và kiểm tra lại. Nếu thiếu tệp đính kèm, cả sự kiện chờ nhập. Chỉ dọn nguồn khi đã kiểm tra kho.
- Kiểm thử hiện dùng dữ liệu giả. Chưa chứng minh OA nhận mọi tin đi hoặc mọi sự kiện nhóm tắt thông báo. Không áp dụng cho nhóm cá nhân.
