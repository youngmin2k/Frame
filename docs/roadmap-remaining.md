# Frame · Kế hoạch hoàn tất phần còn lại

Ngày 13/12/2026 · Mốc mã nguồn `612342e` · Windows x64, Tauri, WebView2.

Mục tiêu là mở board lớn nhanh hơn, chuyển tab và đóng media mà không để lại tác vụ thừa, gửi bản sao đáng tin cậy, tìm lại reference dễ hơn và bảo toàn dữ liệu cũ. Xem [kết quả đã đo](roadmap-validation.md), [cách chạy benchmark](../scripts/bench/README.md) và [nghiên cứu nền tảng](platform-study.md).

## Thứ tự và trạng thái ban đầu

| Đợt | Roadmap gốc | Phần còn lại | Trạng thái |
|---|---|---|---|
| R1 | F01–F07, F21–F22 | Bảo vệ dữ liệu qua nhiều cửa sổ, phiên và phiên bản | [Đã kiểm tra trên Windows](roadmap-validation.md) |
| R2 | F12, F14–F15 | Vòng đời video, bộ nhớ và hủy tác vụ | Đã đo 60 phút và 8 giờ. p95 khởi động 16 video trong 494 chu kỳ là 937 ms. Còn rơi khung khi GPU bận |
| R3 | F02, F13 | Mở board lớn và hiển thị ảnh đầu | Fit All 10.000 ảnh tối đa 0,99 giây trên máy thử 28 luồng và 4,54 giây trên runner 4 vCPU. Qua đối chiếu ảnh gốc và chặn ghi khi board đang mở một phần |
| R4 | F08–F10 | Chia sẻ offline, đóng gói và sửa nguồn | Đã chuyển bản chia sẻ giữa hai runner Windows riêng và Ubuntu |
| R5 | F03, F16–F22 | Tách renderer và kiểm tra thao tác trên Windows | Đã tách bốn nhóm hành vi, qua kiểm tra DPI, hộp thoại, khay và nhập Telex bằng OpenKey |
| R6 | F23–F26 | Lưu đặc trưng ảnh và cập nhật chỉ mục Library | Đã kiểm tra đến 50.000 thẻ và giới hạn giải mã trên Windows |
| R7 | F27–F28 | Đánh giá tìm ảnh theo nội dung và model tùy chọn | [Đã đo 50.000 vector và thử so khớp toàn ảnh, theo vùng trên Flowers, The Met và motif ArtMiner. Các ứng viên còn dưới chuẩn chất lượng. Còn 12 lượt chấm ẩn tên cần người đánh giá](visual-evaluation.md) |
| R8 | F11, F30 | PureRef và các giới hạn tài nguyên | Đã thử các ngưỡng và hai model ở 32 MP. Đã đối chiếu mẫu Legacy và 2.1. Crop chữ nhật và xoay giữ đúng pixel. Nhóm lồng và liên kết ngoài có hướng dẫn chuyển đổi |
| R9 | F15, F20, F29 | Kiểm tra tích hợp, máy khác và nền tảng | Đã thử chuyển file qua Ubuntu offline và macOS ARM64, Windows VM 4 vCPU, hai màn hình khác DPI, SMB loopback và tháo VHDX NTFS. Đã thử Dropbox trên một máy và tải placeholder theo yêu cầu giữa hai Windows VM qua Cloud Files và Syncthing. Còn kiểm chứng USB vật lý, GPU tích hợp và placeholder giữa hai máy dùng cùng dịch vụ cloud có quản lý |
| R10 | Mở rộng F08–F10, F12 và F15 | Tự tối ưu dung lượng video khi Save và Save As | [Kế hoạch và báo cáo chất lượng video](video-save-optimization.md) |

Làm R1 trước các thay đổi đường mở và lưu. R2 và R3 đo riêng trên cùng máy. R4 và R5 có thể tiếp tục trong lúc chờ dữ liệu bên ngoài. R6 cung cấp chỉ mục cho R7. Tìm mẫu hợp lệ cho R7–R8 và kiểm kê thiết bị R9 từ sớm. Khi một ca thiếu điều kiện, tiếp tục các ca độc lập.

## Tiêu chí nghiệm thu

### R1 · Giữ nguyên dữ liệu người dùng

- [x] Dùng file tổng hợp và profile riêng. Kiểm tra hai tiến trình cùng lưu, Save As trùng đích, hủy giữa Save all, lỗi ghi giữa chừng và khôi phục sau khi tiến trình thử bị ngắt. Xác minh bản tốt gần nhất, trạng thái chưa lưu và khả năng lưu thành bản sao.
- [x] Dọn cache khi hai cửa sổ đang đọc, copy, export và lưu. Mở lại Versions, Recovery, bản ghim và năm tab hỗn hợp. Đối chiếu SHA-256, tên tài nguyên, hình học, layer, crop, Section, nhóm, loop, note và liên kết.
- [x] Mở bản sao bằng v2.9.38 rồi lưu lại và so với bản mới. Ghi rõ trường có thể mất như tên riêng của tài nguyên trùng. Thêm cảnh báo hoặc đường lưu bản sao nếu có nguy cơ mất dữ liệu. Tách lỗi mô phỏng khỏi thử ổ vật lý và cloud thật.

### R2 · Bộ nhớ, video và tác vụ nền

- [x] Tự động tổng hợp theo giờ và cùng giai đoạn nghỉ 30–45 giây sau mỗi chu kỳ. Trên dữ liệu cũ, tái hiện 492 chu kỳ, 443/592.875 khung rơi và trung vị nghỉ giờ đầu 811,8 MiB, giờ cuối 862,0 MiB. Chênh 50,2 MiB cần điều tra thêm.
- [x] Đếm player, decoder quan sát được, URL tạm, bitmap, WebGL, hàng đợi và kết quả đến muộn khi đổi nguồn, đóng tab, đóng board. So với board trống và board chỉ có ảnh. Phân biệt cache WebView2 với tài nguyên còn được ứng dụng giữ.
- [x] Kiểm tra hủy theo board cho thumbnail, video, 3D, tài liệu, OCR và Library. Với lệnh native có thể chia nhỏ, kiểm tra hủy giữa các bước. Với lệnh đang chạy buộc phải đợi, thu hồi kết quả, không ghi vào tab khác. Hàng đợi trở về mức ban đầu sau khi đóng.
- [x] Xác minh hover, mute, chọn nhóm, pause, playhead và loop với đủ 16 video 1080p và 4 video 4K. So độ trễ, khung rơi và bộ nhớ trên cùng tải. Chạy 60 phút sau khi sửa và 8 giờ trên bản tích hợp nếu thay đổi vòng đời phát. Điều tra xu hướng tăng kéo dài ngay cả khi bài thử không gặp lỗi.

### R3 · Mở board lớn

Ba lần mở 10.000 JPEG trên bản trước cho trung vị 2.509,6 ms ở backend và 2.747,3 ms đến ảnh đầu. Trung vị tỷ lệ backend trên tổng thời gian là 91,2%. Fit All sau khi mở là phép đo riêng.

- [x] Tách thời gian đọc manifest, kiểm tra ZIP, giải nén, tạo đường dẫn, chuyển dữ liệu tới WebView2 và vẽ. Thử ưu tiên vùng đang nhìn trước khi làm phần còn lại. Giữ kiểm tra quyền truy cập, kiểm tra file và khả năng lưu đầy đủ khi người dùng thao tác sớm.
- [x] So ít nhất ba lượt mở với profile mới và ba lượt mở lại cùng dữ liệu. Ghi rõ trạng thái cache hệ điều hành. Mục tiêu đề xuất là ảnh đầu trong 2 giây với 10.000 JPEG, Fit All kiểm tra pixel trong 2 giây, p95 pan và zoom dưới 25 ms với 1.000 ảnh và 33 ms với 5.000 ảnh. Công bố cả lượt chậm nhất.
- [x] Kiểm tra ảnh xen kẽ crop, blend, chỉnh màu, ICC, palette và media hỗn hợp. Đối chiếu nguồn khi zoom, lấy màu, snapshot và export. Không dùng ảnh giữ chỗ để tính mốc ảnh đầu.

### R4 · Bản chia sẻ dùng được offline

- [x] Kiểm tra link trực tiếp, chuyển hướng, hết hạn, bắt đăng nhập, mất mạng giữa lúc tải và thử lại. Giữ URL bài gốc, đánh dấu rõ nội dung đã nhúng, poster, thiếu nguồn và còn cần mạng. Đối chiếu số thẻ và dung lượng trước và sau khi gộp.
- [x] Mở bản chia sẻ ở profile sạch không có đường dẫn gốc, cache cũ hoặc truy cập mạng trong môi trường thử. Kiểm tra PDF, video, ảnh, 3D và texture, ghi rõ hỗ trợ tệp phụ và phụ đề. Với nguồn không thể đóng gói, liệt kê đúng từng thẻ. Kiểm chứng lại trên máy khác khi có.
- [x] Đo ba lượt ghi board lớn, đỉnh RAM, đĩa tạm, dung lượng lịch sử và phần dữ liệu trùng. Hủy không làm đổi bản gốc hoặc để lại tệp tải dở. Bản chia sẻ đã kiểm chứng ở đợt này giữ nguyên byte media.

### R5 · Kiến trúc và thao tác

- [x] Viết kiểm thử hành vi trước mỗi lần tách. Rà lại lệnh và phiên tab, sau đó tách lần lượt lưu và khôi phục, quản lý media, chọn và biến đổi, công cụ vẽ khỏi renderer. Mỗi thay đổi có thể hoàn tác riêng. Đo bằng hành vi, thời gian phản hồi và vòng đời tài nguyên.
- [x] Kiểm tra phím tùy chỉnh, nhập tiếng Việt, note và website có focus, trình chiếu Section, Quick Peek, Saved Views, khóa canvas và khôi phục camera. Kiểm tra thoát xuyên chuột bằng phím nóng và khay hệ thống, hộp thoại Save/Open khi ghim.
- [x] Kiểm tra trực quan trên bản Windows ở 520 × 440 và 1366 × 768, thêm DPI khác khi có. Trước khi sửa UI, xem thành phần và tài liệu trên trang Supply UI đang hoạt động. Giữ theme tím, Allo, Lucide và toolbar hiện tại.

### R6 · Library

- [x] Lưu đặc trưng ảnh cục bộ có phiên bản thuật toán, khóa theo nội dung và nhận biết nguồn thay đổi. Hạn chế dung lượng, cho dọn và dựng lại. Không ghi chỉ mục cá nhân vào file gửi.
- [x] Mở lại Library không giải mã lại ảnh hợp lệ đã lập chỉ mục. Thử đổi tên, di chuyển, mất ổ, thay nguồn, Undo và dựng lại. Không để Favorite, Compare hay Smart Collection trỏ nhầm thẻ.
- [x] Đo riêng quét ổ, dựng chỉ mục, truy vấn, vẽ và bộ nhớ với 10.000 và 50.000 mục. Kiểm tra ngưỡng 2.000 board và 50.000 mục, bộ lọc màu gần đúng, ảnh trong suốt và trường hợp vượt giới hạn giải mã.

### R7 · Tìm ảnh theo nội dung

- [ ] Chuẩn bị tập ảnh thật được phép dùng, có nhãn do người đánh giá chọn. Tách bản sao, crop, đổi màu, cùng chủ thể khác bố cục và ảnh không liên quan. Báo tỷ lệ đúng trong 10 kết quả đầu theo nhóm, thời gian tạo chỉ mục, CPU, RAM dài hạn và đĩa. Không suy rộng kết quả 132 hình tổng hợp.
- [ ] Chỉ tích hợp khi model cải thiện rõ trên tập thực và phù hợp tài nguyên. Chốt tiêu chí trước khi đo. Nếu đạt, cho tải riêng, hủy, kiểm tra hash, xem dung lượng và giấy phép, xóa model và quay lại tìm theo màu. Kiểm tra mất mạng, tải hỏng, gỡ model và hoạt động offline. Giữ bộ cài gọn và xử lý ảnh trên máy.

### R8 · PureRef và giới hạn

- [x] So mẫu 1.10/1.11 với PureRef thật, đánh giá note, nhóm lồng, ảnh liên kết, crop và thứ tự lớp. Với 2.x, kiểm tra quyền sử dụng và mẫu theo từng phiên bản trước khi triển khai đọc. Chỉ công bố phần đối chiếu được. Giữ hướng dẫn Legacy và không ghi vào file .pur.
- [x] Đối chiếu ngay dưới, bằng và trên các ngưỡng Pinterest, Library, export, tải file, EPUB, OCR và tách nền trong roadmap. Ghi riêng thử logic và thử file thật. Xác minh thông báo, thao tác hủy, dọn tệp dở và bảo toàn nguồn.
- [x] Thử ảnh có tóc, lông, cạnh bán trong suốt và nền gần màu chủ thể với model tách nền tùy chọn trong môi trường thử. So viền, đường nối, thời gian và RAM khi chia vùng gần 32 MP. Giữ giới hạn hiện tại đến khi có bằng chứng.

### R9 · Kiểm chứng cuối

- [x] Chạy JS, Rust, build UI và Tauri với profile riêng. Lặp bộ benchmark tích hợp, so ca xấu nhất, dữ liệu sau mở và lưu, ảnh giao diện và lỗi phát sinh. Lưu mã commit, máy, phiên bản WebView2, lệnh chạy và kết quả vào báo cáo.
- [ ] Kiểm tra máy yếu hoặc GPU tích hợp, tải đồng thời ứng dụng đồ họa, nhiều màn hình DPI khác nhau, ổ rời, cloud hai máy và chia sẻ offline trên máy sạch khi đủ điều kiện. Mỗi ca thiếu môi trường phải ghi rõ lý do và bước kiểm tra tiếp theo.
- [x] Theo bảng nền tảng, thử Linux hoặc macOS khi có môi trường phù hợp. Mốc đầu là mở, sửa, lưu bản sao và chuyển ngược sang Windows giữ nguyên dữ liệu. Sau đó mới đánh giá ký, đóng gói và cập nhật.

### R10 · Tự tối ưu dung lượng video khi lưu

- [ ] Gộp media trùng nội dung ở đường Save và Save As. Tính dung lượng sau gộp, giữ thông tin từng thẻ và định dạng gói. Xác minh file cùng kích thước nhưng khác nội dung, nguồn thay đổi giữa lúc lưu và bản cũ mở được file mới.
- [ ] Chọn đường mã hóa native bằng số đo chất lượng, khả năng phát, hiệu năng và kích thước cài đặt. Backend điều phối phân tích, mã hóa, kiểm tra, hủy, cache và ghi gói. Quy trình gửi dùng Save hoặc Save As hiện có.
- [ ] Qua ngưỡng chất lượng hình, kiểm tra timing, track và đối chiếu A/B ở độ phân giải gốc trên tập clip thực. Xác minh các clip rủi ro hoặc có bằng chứng thiếu đều đi qua đường giữ nguyên nguồn.
- [ ] Đo dung lượng `.frame` thực, thời gian Save nguội và ấm, bộ nhớ, I/O tạm và độ mượt canvas trên máy thử và Windows 4 vCPU. Xác minh không mã hóa lại khi mở và lưu tiếp, chặn ghi đè cũ và phục hồi sau gián đoạn.
- [ ] Mở board nhận trên Windows sạch, offline và thiếu thư mục nguồn. Kiểm tra phát, tua, mốc note, loop, snapshot, tên và vị trí từng thẻ. Đối chiếu trước/sau bằng file, log và báo cáo theo từng clip. Chỉ đánh dấu hoàn tất sau QA tích hợp.

## Quy tắc theo dõi goal

1. Chỉ đánh dấu từng ô sau khi có bằng chứng tương ứng. Ghi riêng kết quả đạt, chưa đạt, chưa chạy, phụ thuộc bên ngoài và quyết định nghiên cứu. Kết quả mô phỏng không thay thế kiểm chứng trên thiết bị thật.
2. Khi phát hiện lỗi, giữ ca tái hiện, sửa và thử lại. Khi thiếu điều kiện, ghi phần cụ thể còn thiếu rồi tiếp tục các việc độc lập. Không đóng goal chỉ vì đã chạy đủ giờ, đã push hoặc đã viết báo cáo.
3. Sau mỗi thay đổi ứng dụng đã kiểm chứng, cập nhật báo cáo, commit và push qua origin. Mở bản mới và đóng an toàn preview thừa do quá trình thử tạo ra. Giữ cửa sổ có thay đổi chưa lưu. Không tạo tag hay phát hành khi chưa có yêu cầu.
4. Trước khi kết thúc, đối chiếu lại từng tiêu chí gốc và bằng chứng. Phân biệt việc hoàn tất nghiên cứu với hỗ trợ thực tế. Không coi tính năng bắt buộc còn thiếu hoặc thử nghiệm bắt buộc chưa chạy là hoàn thành.
