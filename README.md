# ZaDark Mod CuongTQ (Windows)

Phiên bản mở rộng cá nhân dành cho Zalo PC trên Windows, phát triển dựa trên mã nguồn và nền tảng của **[ncdai/zadark](https://github.com/ncdai/zadark)**.

## Chọn cách sử dụng sau mỗi lần Zalo cập nhật

Chạy `Cai-ZaDark-CuongTQ.cmd --check` từ thư mục đã giải nén. Bộ cài chọn phiên bản mới nhất và đọc thông tin [ASAR Integrity của Electron](https://www.electronjs.org/docs/latest/tutorial/asar-integrity) từ tệp chương trình. Nếu Zalo có thông tin này, bộ cài đối chiếu SHA-256 của phần đầu gói trước khi quyết định. Bộ gỡ cũng dùng cùng phép kiểm tra.

| Mã trả về khi kiểm tra | Ý nghĩa | Cách dùng |
|---|---|---|
| 0 | Đạt kiểm tra cấu trúc cho tích hợp, chưa bảo đảm mọi tính năng chạy trên bản mới | Đọc thông báo trước khi cài. Đã thử trên Zalo 26.11.12 dùng thư mục app.asar. |
| 2 | Gói có bảo vệ và khớp với chương trình | Giữ nguyên Zalo. Dùng `Nhat-Ky-Zalo.cmd` cho thông báo mới và `Ra-Viec-CuongTQ.cmd` cho kho cũ. Đã kiểm tra trên Zalo 26.12.10. |
| 1 | Không đọc được, sai cấu trúc hoặc gói không khớp | Dừng cài. Kiểm tra bản Zalo gốc trước khi tiếp tục. |

### Đồng bộ trực tiếp nhóm OA/GMF qua OpenAPI (thử nghiệm)

Dùng cho nhóm do OA quản lý. Chương trình gọi máy chủ Zalo, không phụ thuộc vào cửa sổ Zalo PC, thiết lập thông báo hay máy chủ webhook riêng. Đây không phải tích hợp vào ứng dụng Zalo PC và không truy cập nhóm cá nhân. Mới kiểm thử với phản hồi API mô phỏng.

1. Cần Node.js 22 trở lên, ứng dụng được OA ủy quyền quản lý thông tin OA và thông tin nhóm, cùng mã các nhóm GMF được phép lưu. Xem [hướng dẫn cấp quyền](https://oa.zalo.me/home/documents/guides/Khoi-tao-ung-dung-va-cap-quyen_117071366476220195).
2. Mở `Dong-Bo-GMF.cmd`, nhập thư mục kho riêng đã có, sau đó nhập ID nhóm cách nhau bằng dấu phẩy. Tệp lưu không mã hóa. Chỉ nhập `LUU` khi có quyền lưu và đã kiểm tra đường dẫn.
3. Nhập access token OA trong ô nhập ẩn trên máy. Không gửi token qua chat, không ghi vào mã nguồn hay dòng lệnh. Công cụ dùng token trong phiên để [xác minh OA](https://docs.zaloplatforms.com/docs/OA/quan-ly/quan-ly-thong-tin-oa/lay-thong-tin-zalo-official-account) và [đọc tin GMF](https://docs.zaloplatforms.com/docs/OA/nhom-chat-gmf/quan-ly/group_conversation). Nếu xác thực hoặc gọi API thất bại, kiểm tra quyền và hạn mức trước khi mở lại. Không tự gia hạn token.
4. Giữ cửa sổ mở, Ctrl+C để dừng. Mỗi lượt đọc tối đa 10 trang, 10 tin/trang/nhóm, nghỉ 60 giây sau mỗi lượt. Chỉ đọc được lịch sử trong phạm vi API trả về. Tin đã biến mất trước khi đọc hoặc ảnh hết hạn có thể không lưu được. Công cụ không phát hiện hay xác nhận thao tác thu hồi.
5. Mở cùng kho bằng `Luu-Chon-Loc.cmd` để xem hoặc `Ra-Viec-CuongTQ.cmd` để xuất. Tin đi là tin do OA gửi, không suy ra cá nhân vận hành. Công cụ nhận văn bản, đường dẫn có văn bản và ảnh JPEG/PNG tối đa 25 MiB từ URL HTTPS trực tiếp của miền con zdn.vn. Không chuyển token sang máy chủ ảnh, không theo chuyển hướng. Chưa hỗ trợ video qua API này. Ảnh lỗi chờ lần đọc tiếp theo nếu tin còn trong cửa sổ đồng bộ.

Đối với nhóm cá nhân, dùng nhật ký thông báo và sao lưu thư mục như bên dưới. Không có bảo đảm lấy được tin đi, tin nhóm im lặng hay tệp chưa tải.

### Tự động sao lưu tệp mới và nhận dữ liệu OA

Mở `Sao-Luu-Tu-Dong.cmd` trên Windows có Node.js 22 trở lên. Chọn một chế độ, chọn hai thư mục nguồn và kho đã có, kiểm tra đường dẫn rồi nhập `LUU`. Để cửa sổ mở trong phiên. Dừng bằng Ctrl+C. Không có tác vụ nền khi đóng cửa sổ. Chỉ dùng thư mục riêng có dữ liệu bạn được phép lưu. Tệp đích không mã hóa.

- **media** nhận sự kiện thay đổi thư mục, đồng thời quét dự phòng mỗi giây và tự sao chép tệp JPG, PNG, MP4 mới hoặc thay đổi sau khi bắt đầu, ngay trong thư mục đã chọn. Dùng thư mục chỉ dành cho tệp Zalo tải về. Không chọn Downloads chung, thư mục dữ liệu ứng dụng, bộ nhớ đệm hoặc thư mục đồng bộ. Mọi ảnh/video phù hợp trong thư mục nguồn đều có thể được lưu. Chương trình không xác định được ứng dụng nào đã tạo tệp. Không đọc thư mục con, không yêu cầu Zalo tải thêm tệp. Tệp đã có lúc mở không được nhập lại. Tệp cần ổn định qua hai lượt kiểm tra cách nhau ít nhất 250 ms, đủ cấu trúc cơ bản và khớp SHA-256 khi sao chép. Nếu tệp biến mất quá sớm, không được tải về, đang ghi dở hoặc bị khóa, có thể không có bản sao.
- **oa** đọc các tệp `*.zdc.json` đã chuẩn hóa trong thư mục đầu vào, gồm tệp có sẵn. Đây là khâu nhập sau máy chủ, chưa phải kết nối trực tiếp Zalo. Không đặt thư mục đầu vào ở nơi người lạ có thể ghi. Xem [định dạng dữ liệu OA](OA-INBOX.md).

Mở `Luu-Chon-Loc.cmd` → **Mở kho**, chọn kho đích để xem lại. Chọn lại thư mục để làm mới. Kho tự động chỉ cho xem. Ảnh/video từ chế độ media được đánh dấu chưa rõ hội thoại, không gán người gửi hoặc giờ gửi và không xuất thành tin trong kỳ rà việc. Dùng `Ra-Viec-CuongTQ.cmd` cho tin OA có thời gian xác định. Nếu chương trình báo lỗi, giữ nguyên nguồn để thử lại. Nếu máy dừng đột ngột, tệp write.lock có thể còn lại. Chỉ sau khi đã đóng hết các phiên ghi và sao lưu kho, kiểm tra và đổi tên tệp khóa cũ của kho bị ảnh hưởng.

### Lưu chọn lọc với Zalo PC 26.12.10

Đây là cửa sổ phụ trên Windows. Chương trình không tự đọc nội dung trong Zalo và không tự theo dõi clipboard. Chỉ lưu tin và tệp bạn có quyền sao lưu.

1. Mở `Luu-Chon-Loc.cmd` hoặc bấm **Lưu chọn lọc** trong nhật ký. Có thể bật **Ghim trên cùng** và đặt cửa sổ cạnh Zalo.
2. **Mở kho** để chọn thư mục riêng. Dữ liệu không mã hóa. Nhập tên vào ô bên trái **Tạo hội thoại**, sau đó bấm nút tạo. Nếu hai nhóm trùng tên, tạo riêng và đối chiếu mã sau tên.
3. Sao chép tin còn hiển thị trong Zalo và dán vào ô nội dung. Chọn **Tôi gửi** cho tin đi hoặc nhập tên người gửi cho tin nhận. Cách này dùng được với nhóm tắt thông báo khi bạn chọn và dán nội dung. Điền giờ gửi theo giờ Việt Nam, ví dụ `20/12/2026 08:30`. Khi bỏ trống, tin vẫn được lưu nhưng không đưa vào kỳ rà việc.
4. Với ảnh và video, dùng [Lưu về máy của Zalo](https://help.zalo.me/huong-dan/chuyen-muc/nhan-tin-va-goi/nhan-tin/tai-ve-may-luu-My-Documents-cac-anh-video-file-quan-trong-tren-zalo/) khi tệp còn truy cập được. Bấm **Ảnh / video**, chọn một tệp PNG, JPG hoặc MP4 rồi bấm **Lưu vào hội thoại**. Cần codec Windows tương ứng để phát video.
5. Chọn dòng đã lưu để xem lại, kể cả khi tệp nguồn không còn. Không thể lấy lại tệp chưa lưu sau khi bị thu hồi. Kho lưu riêng bản sao theo SHA-256, lịch sử trong `messages/messages.json`, bản trước trong `messages.json.previous`. Khi muốn xóa toàn bộ dữ liệu của một hội thoại, lưu ý cả thư mục media và bản trước.
6. Trong `Ra-Viec-CuongTQ.cmd`, chọn đúng thư mục cha đã mở. Gói xuất ghi rõ nguồn thủ công (`source=manual`) và chiều gửi nhận theo lựa chọn của bạn. Gói không chứa dữ liệu nhị phân ảnh/video.

### Lưu thông báo mới và xem lại nội dung đã lưu

Đã thử trên Zalo PC 26.12.10 ở Windows. Nhật ký là cửa sổ riêng, đọc thông báo do Windows cung cấp qua [UserNotificationListener](https://learn.microsoft.com/en-us/windows/apps/design/shell/tiles-and-notifications/notification-listener). Không sửa Zalo, không yêu cầu đăng nhập lại và không tự chạy khi mở máy. Cần Windows PowerShell 5.1 và quyền đọc thông báo đã được Windows cho phép. Nếu quyền không khả dụng, công cụ dừng.

1. Giải nén toàn bộ ZIP và chạy `Nhat-Ky-Zalo.cmd`. Bấm **Chọn thư mục**, chọn một thư mục riêng trên máy. Nhật ký tạo thư mục con `ZaloNotifications`. Các tệp JSON chứa văn bản không mã hóa. Không chọn thư mục dùng chung hay đồng bộ nếu không muốn chia sẻ dữ liệu.
2. Bấm **Bắt đầu** và xác nhận đường dẫn. Cửa sổ phải đang mở, có thể thu nhỏ. Bộ lọc chỉ nhận thông báo có mã ứng dụng `com.vng.zalo` từ thời điểm bắt đầu. **Dừng** hoặc đóng cửa sổ để kết thúc. Mở lại không tự bật.
3. Để đọc lại, chọn cùng thư mục cha, gõ từ khóa và chọn một dòng. Không cần bấm Bắt đầu để xem bản cũ. Mỗi thông báo có tệp riêng. Đóng nhật ký trước khi tự xóa các tệp không muốn giữ.
4. Chỉ lưu những gì hiển thị trong thông báo. Tin gửi đi, nhóm tắt thông báo, cửa sổ đang mở, thông báo bị ẩn, gộp, rút gọn hoặc biến mất trong khoảng kiểm tra một giây có thể thiếu nội dung. Không tải tệp đính kèm. Không thể khôi phục tin đã mất trước khi lưu. Thông báo biến mất không chứng minh tin bị thu hồi. Nhật ký không có ID hội thoại đáng tin cậy nên được giữ riêng khỏi kho xuất rà việc.

**Thử lại sau mỗi lần cập nhật Zalo.** Từ PowerShell trong thư mục dự án, chạy `powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File test/notification-live.ps1`. Khi thấy READY, thu nhỏ Zalo và nhờ tài khoản khác gửi đúng `ZDC TEST 102`. Chờ ít nhất 15 giây rồi thu hồi. Chương trình chỉ thử lưu chuỗi cố định với tên giả, kiểm tra đọc lại khi thông báo biến mất và dọn thư mục tạm. Nếu thất bại, kiểm tra xem Windows có nhận được thông báo có nội dung từ Zalo hay không. Không suy diễn khả năng tương thích chỉ từ số phiên bản.

### Rà việc độc lập trên Windows

1. Dùng Node.js 22 trở lên. Mở `Ra-Viec-CuongTQ.cmd`, kéo thư mục sao lưu vào cửa sổ và nhấn Enter. Chọn thư mục cha có cấu trúc `ZaloBackup/<hội thoại>/messages/messages.json`.
2. Kiểm tra mã nhận diện của từng hội thoại, nhập số thứ tự như `1,3` hoặc `*` để chọn tất cả. Chọn 7, 14, 30 hoặc 90 ngày và nhập tên thường dùng nếu cần.
3. Chọn thư mục đích đã có. Công cụ tạo tệp JSON có mã tham chiếu tin nhắn và thống kê nguồn lỗi. Tệp chứa nội dung riêng tư. Chọn nơi lưu phù hợp và tránh thư mục đồng bộ nếu muốn giữ trên máy.

Công cụ đọc kho đã sao lưu, không truy cập tài khoản hay thu tin mới. Chế độ này không thêm giao diện, thông báo, tính năng thu hồi hoặc sao lưu tự động vào Zalo. Không dùng bộ cài cũ để sửa gói có bảo vệ.

Ví dụ chạy từ PowerShell khi đã có hai thư mục nguồn và đích

```powershell
.\Ra-Viec-CuongTQ.cmd "D:\ZaloBackup" "1,3" 14 "D:\BaoCao"
```

## Chế độ tích hợp

### Kiểm tra thu hồi trong Zalo PC

Mở **Tiện ích → Kiểm tra thu hồi → Chạy thử**. Ba phép thử dùng dữ liệu mẫu trong thư mục tạm, không gửi tin. Bản sao Zalo 26.11.12 với ZaDark 26.3 đã đạt 3/3 trong tiến trình Zalo. Chưa xác nhận bằng thao tác thu hồi tin thật.

Bản ghi và tệp đa phương tiện được phân biệt theo ID hội thoại và mã tin. Bản ghi cũ thiếu ID vẫn được giữ nhưng không dùng để hiển thị lại. Khi tệp `_recall-cache.json` hỏng, hãy sao chép nguyên tệp trước khi khôi phục. Đối chiếu thông báo chỉ dùng tên đầy đủ sau chuẩn hóa trong khoảng 90 giây. Hai nhóm trùng hẳn tên vẫn có thể khó phân biệt nếu thông báo không kèm ID.

## Trước khi cài bản thử nghiệm 1.0.2

Chạy `Cai-ZaDark-CuongTQ.cmd --check` để kiểm tra tương thích trước khi cài. Với gói `app.asar` đủ điều kiện tích hợp, bộ cài sao lưu tệp chương trình vào `CuongTQ-backup-...` cạnh tệp gốc và chuẩn bị gói mới trước khi đóng Zalo. Bản này dùng để khôi phục chương trình, không chứa lịch sử trò chuyện.

### Chọn nơi lưu

1. Sau khi cài hoặc nâng cấp từ 1.0.1, mở **Tiện ích → Tự động sao lưu**. Tính năng này mặc định tắt. Chọn thư mục và kiểm tra đường dẫn đầy đủ trước khi xác nhận. Thư mục được đồng bộ có thể đưa hội thoại lên đám mây.
2. Khi chưa chọn, đường dẫn mặc định cho xuất thủ công và bộ nhớ đệm là `Documents\ZaloBackup` trong thư mục người dùng. Thiết lập thư mục riêng trước đó vẫn được giữ. Tắt sao lưu tự động không tắt bộ nhớ đệm tin thu hồi.
3. Mỗi ID hội thoại có một thư mục `conv-…`. Tên nhóm vẫn hiện khi xuất. Nếu thiếu ID, quá trình sao lưu hội thoại sẽ bỏ qua lượt đó. Kho cũ theo tên vẫn là nguồn riêng khi rà việc. Chọn cả hai nguồn nếu cần lịch sử trước và sau nâng cấp. Kiểm tra thủ công các kho từng trộn nhóm.
4. Nếu báo lỗi, kiểm tra quyền ghi, dung lượng và các tệp `messages.json`, `links.json`. Sao chép nguyên thư mục trước khi khôi phục. Bản lỗi được giữ nguyên và dữ liệu đang hiển thị sẽ được thử lại ở chu kỳ sau.

Chạy `node --test` bằng Node.js 22 trở lên để kiểm tra với dữ liệu giả.

## Nguồn gốc và Giấy phép

- Dự án gốc: **[ZaDark](https://github.com/ncdai/zadark)** của tác giả **ncdai** (giấy phép **Mozilla Public License 2.0 — MPL-2.0**).
- Kho mã nguồn này giữ nguyên phần lõi của ZaDark (`payload/zadark/`) và chỉ bổ sung thêm các tiện ích cá nhân theo nhu cầu sử dụng riêng, không dùng cho mục đích thương mại. Mọi bản quyền và công sức xây dựng nền tảng gốc đều thuộc về dự án ZaDark (`ncdai/zadark`).

## Tính năng chính

- **Bảng điều khiển gộp 2 tab (`ZaDark` và `Tiện ích`)**: toàn bộ cài đặt giao diện/riêng tư của ZaDark (chế độ Sáng/Tối/Hệ thống, Google Fonts, cỡ chữ, dịch tin nhắn, hình nền trò chuyện, ẩn nội dung/tên/ảnh đại diện, chặn trạng thái Đang soạn/Đã nhận/Đã xem, phím tắt) nằm chung trong một biểu tượng `Tiện ích` cùng các công cụ bổ sung.
- **Xem tin nhắn đã thu hồi**: lưu đệm cục bộ văn bản, ảnh và video trước khi bị thu hồi; làm sạch ký tự reaction thừa; nhấn vào ảnh hoặc video bị thu hồi để xem/phát lại bằng trình xem kiểu Zalo PC (zoom, xoay, tải xuống, sao chép ảnh).
- **Popup thông báo gọn**: hiển thị ảnh nhóm/hội thoại, tên nhóm sạch tiền tố, ưu tiên nhãn phân loại hoặc phân nhóm (`Cộng đồng`, `Nhóm`, `Cá nhân`, `Người lạ`) và che nội dung tin nhắn (`••••••`).
- **Tự động sao lưu và xuất dữ liệu**: sao lưu tin nhắn, ảnh, video và tệp đính kèm theo thư mục tự chọn; hỗ trợ xuất toàn bộ hội thoại (HTML, TXT, JSON, CSV) và gom dữ liệu rà việc từ nhiều hội thoại.
- **Ổn định trên Windows**: tự đồng bộ màu nền cửa sổ gốc Win32 với chủ đề ZaDark để tránh chớp trắng khi thu nhỏ/hiện Zalo, trì hoãn đọc cookie `persist:zalo` sau khi Zalo mở xong cơ sở dữ liệu tránh phải quét QR lại khi khởi động.
- **Bộ cài đặt và gỡ cài đặt một chạm**: tự nhận diện phiên bản Zalo mới nhất, đóng gói `app.asar` ngay cả khi Zalo đang mở (có hiển thị tiến trình %), tích hợp sẵn ZaDark 26.4 khi Zalo chưa có và tự động dùng engine `.NET` nếu máy không cài Node.js.

## Cài đặt và Gỡ cài đặt

1. Tải mã nguồn hoặc giải nén toàn bộ tệp `.zip` (**Extract All...**) ra một thư mục riêng, giữ nguyên `Install.ps1`, `asar-patch.js` và thư mục `payload/`. Không bấm chạy trực tiếp bên trong cửa sổ xem trước `.zip`.
2. Bấm đúp `Cai-ZaDark-CuongTQ.cmd` để cài đặt (hoặc chạy `Cai-ZaDark-CuongTQ.cmd --check` để kiểm tra tương thích trước).
3. Để gỡ Tiện ích CuongTQ (giữ nguyên ZaDark gốc và dữ liệu sao lưu hội thoại), chạy `Go-ZaDark-CuongTQ.cmd`.
