# Frame · Tự tối ưu video khi lưu

Ngày 15/12/2026 · Kế hoạch R10 · Windows x64, Rust và WebView2.

**Trạng thái 25/12/2026:** mục 1 phần "Gộp media trùng nội dung" đã hoàn tất cho Save và Save As — dùng chung `sharing::coalesce` (hash SHA-256 theo loại/đuôi/kích thước, giữ `assetLabel` riêng cho từng thẻ) và kiểm tra lại revision nguồn sau khi staging trước khi commit; nguồn đổi giữa lúc lưu sẽ báo lỗi và giữ bản board cũ. Đã kiểm thử `save_and_save_as_pack_equal_media_once_with_their_own_labels` và `source_changed_during_save_keeps_previous_board`.

**Spike chọn encoder (25/12/2026):** Media Foundation H.264 Sink Writer có sẵn và chạy được trên máy phát triển (Windows x64): mã hóa 90 khung tổng hợp 1920×1080 @30fps, 8 Mbps qua `IMFSinkWriter` + `IMFMediaType` (RGB32 input, H.264 MP4 output) ra **2.639.455 byte trong ~230 ms**. Spike là chương trình tạm, đã gỡ khỏi repo; chưa đo chất lượng (VMAF/SSIM), chưa giải mã kiểm chứng, chưa xử lý nguồn/audio nhiều track và chưa so với đường WebCodecs hiện có (`video-compression.js`). Các mục còn lại của R10 (mã hóa video native tự động khi lưu, cổng chất lượng, cache/hủy, đo hiệu năng và QA máy sạch) chưa triển khai.

**Spike pipeline giải mã → mã hóa → đo chất lượng (25/12/2026):** dùng clip mẫu cục bộ 1920×1080 H.264 30fps, 1005 khung, 12,31 MB, không có track audio. Đọc nguồn bằng `IMFSourceReader` (NV12) → ghi bằng `IMFSinkWriter` H.264 → giải mã lại bằng `SourceReader` để so luma. Mỗi khung được copy luma/chroma với stride nguồn (nguồn có chiều cao căn 1088) về NV12 chuẩn 1920×1080; timestamp dời về 0, duration giữ nguyên. Kết quả (SSIM luma toàn khung, lấy mẫu 2×2 — chỉ là chỉ dấu nhanh, không thay VMAF/SSIM khối):

| Bitrate đích | Kích thước | So với nguồn | Thời gian encode (1005 khung) | SSIM luma mean / min |
|---|---|---|---|---|
| 1 Mbps | 4.958.330 B | 40,3% | ~3,05 s | 0,9394 / 0,7550 |
| 2 Mbps | 8.269.861 B | 67,2% | ~3,02 s | 0,9932 / 0,9696 |
| 3 Mbps | 12.419.538 B | 100,9% | ~3,12 s | 0,9966 / 0,9832 |

Giải mã lại cả nguồn + đầu ra để so sánh mất ~3,8 s; số khung và thời lượng khớp (1005 khung, đầu ra 0..33,47 s). Kết luận: đường native đủ nhanh trên máy này, nhưng **không được dùng bitrate cố định theo pixel** như công thức nén thủ công hiện tại — với clip đã nén tốt, 3 Mbps còn làm file to hơn nguồn; bắt buộc chọn bitrate theo thử nghiệm và luôn giữ nguồn nếu không đạt cả ngưỡng dung lượng (≥15% nhỏ hơn) lẫn chất lượng. Chưa làm: audio/nhiều track, timestamp VFR, kiểm định VMAF/SSIM khối đúng chuẩn, cache/hủy/staging trong Save, so sánh với WebCodecs hiện có, QA trên máy sạch.

**Triển khai bước đầu (25/12/2026):** thêm `src-tauri/src/video_optimize.rs` (Windows Media Foundation, feature `Win32_Media_MediaFoundation`); trên `main` sau 2.9.40 module đã được đưa lại nhưng **mặc định tắt**, chỉ chạy khi đặt `FRAME_VIDEO_OPTIMIZE=1` (QA) — khi bật sẽ chạy trong `board_bundle::stage` cho mọi đường đóng gói (Save, Save As, bản chia sẻ):
- Chỉ xét video cục bộ `.mp4` có hộp `ftyp`, 64 KiB–512 MiB, đúng **một track video H.264** với hồ sơ 8-bit: phải có ít nhất một bản ghi `avcC` hợp lệ (`configurationVersion = 1`) và mọi profile_idc tìm thấy chỉ thuộc {66, 77, 88, 100} (Baseline/Main/Extended/High; từ chối High 10, High 4:2:2, High 4:4:4) (không audio/track phụ), kích thước chẵn ≤ 4096 px, không có rotation, pixel vuông, có frame rate; từ chối transfer/primaries HDR rõ ràng; metadata interlace phải là progressive hoặc mixed nhưng mọi khung giải mã phải không có cờ `MFSampleExtension_Interlaced`. Clip khác đi đường nguyên gốc.
- Giải mã NV12 → `IMFSinkWriter` H.264 MP4; thông tin video (kích thước) dò một lần, bitrate khởi điểm = `pixels × 1.1` bps (tối thiểu 180 kbps). Thang bitrate thích ứng thử tối đa 3 lần trong tổng ngân sách 30 s (vẫn giữ 20 s cho mã hóa và 20 s cho kiểm định mỗi lần; không bắt đầu ứng viên mới khi tổng đã quá 30 s): nếu file ra vẫn > 85% kích thước gốc nhưng chất lượng đạt thì thử lại ở 75% bitrate (không dưới 180 kbps); nếu file ra đạt ≤ 85% nhưng chất lượng trượt thì thử lại ở 133% bitrate (tối đa 2× bitrate gốc); cả hai cùng trượt thì dừng. Mỗi lần thử dùng tệp tạm riêng và phải qua đủ các cổng kiểm định; giữ nguyên timestamp/duration từng khung (dời mốc đầu về 0). Timestamp nguồn phải tăng dần và duration > 0.
- Kiểm định bằng giải mã lại nguồn + đầu ra: số khung khớp, **từng khung** có timestamp/duration lệch ≤ 1 ms so với nguồn, tổng thời lượng lệch ≤ 10 ms, SSIM luma theo khối 8×8 (lấy mẫu mỗi 2 pixel) đạt mean ≥ 0,985, p05 ≥ 0,965, khung xấu nhất ≥ 0,93, và file ra ≤ 85% kích thước gốc. Trượt tất cả các lần thử → giữ nguyên nguồn và ghi dấu `.keep`; lỗi Media Foundation/ngân sách/khung-thời gian dừng ngay và đi đường lỗi hiện có (chỉ ghi `.keep` cho lỗi xác định).
- Cache trong `<profile>/video-optimize-cache/`: `<sha256 nguồn>-v1.mp4` khi đạt, `<sha256>-v1.keep` khi trượt có tính xác định (không ghi cho lỗi tạm như quá ngân sách/MF), `<sha256 file đã tối ưu>.done` để lần lưu sau/mở lại không mã hóa lại. Kiểm tra revision nguồn trước khi hash, sau khi hash và sau khi mã hóa; nguồn đổi giữa chừng thì bỏ kết quả. Mỗi job dùng file tạm riêng; cache giới hạn 1 GiB (xoá file cũ nhất) và dọn tạm cũ hơn 6 giờ.
- Ngân sách theo lần lưu: mỗi lần `stage()` khi bật cờ QA tạo một hạn chót chung 20 s (`SAVE_BUDGET`) dùng cho mọi video trong lần lưu đó. Cache/done/keep vẫn được kiểm tra trước khi cắt ngân sách; hết 20 s thì không bắt đầu mã hóa/kiểm định hay ứng viên mới, không ghi `.keep` do ngân sách và lưu nguyên video gốc.
- Kiểm thử: unit test SSIM/cache/marker; test có điều kiện `FRAME_VIDEO_OPTIMIZE_SAMPLE` chạy trên clip thật. Clip mẫu 12,31 MB đã nén tốt bị cổng chất lượng từ chối (SSIM khối mean 0,9713 / p05 0,9294 / min 0,8035; đầu ra 9,46 MB = 76,8%) → fallback nguồn; clip tổng hợp 20 Mbps 4,10 MB được nhận (ra 0,76 MB = 18,5%, SSIM mean 0,9907 / p05 0,9890 / min 0,9887) và board lưu đúng asset 0,76 MB. Toàn bộ test Rust 148 đạt / 13 bỏ qua.
- **Hủy lưu (29/12/2026):** nút Cancel trên toast khi đang lưu tạo một job hủy riêng cho từng lần lưu (`save-board` mang UUID `job`; frontend gửi `cancel-job`). Backend kiểm tra cờ hủy trong vòng lặp encode/verify của bộ tối ưu video, khi staging/gzip từng asset và ngay trước khi commit thay board; hủy giữa chừng dừng mã hóa/kiểm định, xóa tệp tạm, không ghi `.keep` hay cache `.mp4`, không thay board đích và bỏ kết quả trả về trễ.
- Chưa làm: VMAF/SSIM chuẩn, audio/nhiều track/rotation, xác minh chính thức 10-bit, giữ metadata container (chapters/timecode/colors), so sánh WebCodecs, QA máy sạch. Các ngưỡng trên là cổng tạm thời, cần A/B người dùng trước khi chốt.

Người dùng bấm **Save** hoặc **Save As**, sau đó gửi một tệp `.frame`. Frame tự phân tích nguồn, chọn cách đóng gói và kiểm tra đầu ra ở backend. Media cục bộ có thể mở offline trên máy nhận. Link web vẫn theo hành vi hiện có. Giao diện dùng luồng lưu hiện tại và phản hồi đang lưu khi cần. Mọi bước tối ưu chạy cục bộ. Nếu cần chỉnh phản hồi giao diện, đối chiếu thành phần trên Supply UI trước.

## 1. Gộp nội dung và chuẩn bị tác vụ

- Dùng đường ghi gói chung cho Save, Save As và bản chia sẻ. Giữ dữ liệu theo thẻ như tên, vị trí, crop, layer, nguồn, loop và note. Ảnh, video và audio cùng loại và định dạng có thể dùng chung payload khi SHA-256 khớp. Media có tệp phụ tiếp tục dùng logic đóng gói tương ứng.
- So nhóm ứng viên theo loại, kích thước và định dạng trước khi đọc. Dùng revision nguồn kết hợp hash để kiểm tra file thay đổi khi đang đọc, tránh đọc đầy đủ hai lần khi đã có kết quả hợp lệ và xác nhận revision lại trước khi thay archive.
- Tính dung lượng staging từ media thực tế sau gộp và quyết định nén. Báo kích thước file cuối từ gói đã ghi. Các phép đo đầu tiên tách chi phí đọc, hash, mã hóa, kiểm định, ghi ZIP và ghi Versions.

## 2. Mã hóa cục bộ qua Rust

- Rust điều phối hàng đợi phân tích, encoder, kiểm định và staging. Luồng thường ưu tiên chuẩn bị sau khi nhập media và khi canvas ít hoạt động. Khởi điểm thử một tác vụ nặng mỗi profile, rồi đo để quyết định hạn mức. Mã hóa đọc và ghi theo luồng. Renderer chỉ gọi lệnh lưu và nhận trạng thái.
- Trên Windows thử bộ mã hóa hệ thống Media Foundation và một đường phần mềm để đối chiếu. Chọn H.264 MP4 8-bit SDR làm định dạng thử tương thích rộng. Quyết định encoder và cách phân phối theo kết quả chất lượng, hỗ trợ sạch offline, giấy phép và kích thước bộ cài. Các codec khác chỉ bật sau khi kiểm chứng người nhận phát được.
- Giữ kích thước hiển thị, timestamp từng khung, thời lượng, số khung, tỉ lệ khung, rotation, màu, danh sách track và offset A/V. Copy track audio và các track tương thích. Ở đợt đầu, giữ nguyên nguồn khi gặp HDR, alpha, codec và metadata chưa xác minh được, hoặc khi remux làm mất track.
- Dò khả năng giảm bitrate bằng mẫu có cảnh chuyển nhanh, chuyển cảnh, chữ, vùng tối và nét mảnh. Ưu tiên phương án có chất lượng cao nhất đạt cả ngưỡng dung lượng và chi phí. Nếu thiếu khả năng kiểm tra đầy đủ, giữ byte nguồn. Chỉ lưu một payload cho mỗi nội dung.
- Cache theo hash nguồn, revision, encoder và phiên bản quy tắc chất lượng. Ghi dấu nhận diện đầu ra đã chấp nhận tương thích với gói hiện có. Kiểm tra nguồn thay đổi, Undo và các lần Save tiếp theo. Khi đóng board, đổi nguồn hoặc hủy, backend hủy tác vụ, dọn tệp tạm và bỏ kết quả trễ.
- Save dùng kết quả đã xác minh hoặc tiếp tục trong đường lưu có thể hủy nếu thời gian còn hợp ngân sách đo được. Nếu encoder lỗi, quá tải hoặc kết quả chưa kịp kiểm định trong ngân sách, lưu payload gốc. Khi ghi lỗi hoặc hết đĩa, giữ archive trước đó và dữ liệu chưa lưu. Tận dụng optimistic concurrency, Versions, staging và recovery hiện có.

## 3. Điều kiện chấp nhận video đã mã hóa

Tối ưu tự động chỉ dùng kết quả khi **đạt tất cả** điều kiện dưới đây. Nếu yêu cầu nghiệp vụ là giữ từng pixel hoặc bitstream, chọn đường nguyên gốc. Ngưỡng số đo bên dưới là mốc bảo thủ để sàng lọc ứng viên trong QA và sẽ được đối chiếu với kết quả A/B trước khi chốt luật sản phẩm.

| Điều kiện | Cách xác minh |
|---|---|
| Có lợi về dung lượng | Payload nhỏ hơn ít nhất 15% ở mốc thử. Báo chênh lệch byte tuyệt đối để thấy tác động thực trên cả board. |
| Giữ hình học và timeline | So kích thước hiển thị, số frame, timestamp tương đối từng frame, thời lượng, SAR, rotation, range và metadata màu. Chấp nhận sai số timestamp do timebase mới tối đa một tick của container đích với số frame và thứ tự giữ nguyên. Kiểm tra chuỗi VFR bằng timestamp thay vì FPS trung bình. |
| Giữ track và âm thanh | So danh sách track, ngôn ngữ, offset A/V và nội dung packet audio khi copy. So qua hết frame và kiểm lỗi giải mã. |
| Chất lượng toàn video | Mốc thử VMAF trung bình ≥97, p05 ≥95, khung xấu nhất ≥90 và SSIM kênh sáng p05 ≥0,990 ở độ phân giải gốc. Căn theo timestamp trước khi so. Ghi rõ nếu VMAF phải đo ở phiên bản thu nhỏ. SSIM và đối chiếu khung vẫn ở kích thước nguồn. p05 là mốc mà 95% khung đạt bằng hoặc cao hơn. |
| Chi tiết người dùng cần soi | So A/B giấu tên ở 100% và 200%, tại thời gian thực và từng khung. Kiểm tra vùng chữ nhỏ, line art, hạt, chuyển động nhanh và gradient tối. Xuất ảnh crop 1:1 và xem khung có chỉ số xấu nhất. Nếu mép chữ hoặc chi tiết cần soi suy giảm, giữ nguồn ngay cả khi điểm tổng đạt. |

Dùng VMAF và SSIM làm thước đo QA. Đo chi phí kiểm định toàn clip trong luồng Save trước khi chọn cách kiểm tra runtime. Backend có thể từ chối sớm bằng mẫu. Những clip thiếu kiểm tra chất lượng đầy đủ hoặc thuộc nhóm chưa được hiệu chuẩn đi theo đường nguyên gốc. Không mở rộng một kết quả trên benchmark sang HDR hoặc nội dung 4K chưa được xác minh.

## 4. QA tích hợp và báo cáo nghiệm thu

| Nhóm | Ca cần chạy | Bằng chứng |
|---|---|---|
| Clip thực | Animation có line art, gameplay nhiều chuyển động, live-action, screen recording có chữ, 1080p và 4K, 24/30/60 fps, VFR, file điện thoại có rotation | Tệp nguồn được phép dùng, credit và SHA-256, đoạn kiểm tra và slide A/B cho vùng rủi ro |
| Nguồn cần giữ nguyên | Video đã nén tốt, HDR/10-bit, alpha, nhiều audio/track phụ đề, clip có thuật toán kiểm tra không đủ bằng chứng | SHA-256 của payload được giữ và lý do từng file |
| Board và người nhận | Một clip dùng lại, clip trùng khác tên, clip giống kích thước nhưng khác nội dung, 100 thẻ hỗn hợp và board 16 video. Mở trên máy Windows sạch offline và bản Frame trước | Kích thước ZIP thực, số file nhúng, báo cáo playback, seek, loop, note, snapshot và kết quả mở lại |
| Tài nguyên và lỗi | Save lần đầu, Save có cache, lưu lại sau mở gói, hủy, hết chỗ, nguồn đổi, lưu cạnh tranh, crash khi staging. Đo cùng thao tác pan/zoom và video hover | Trung vị, p95, ca chậm nhất, RAM đỉnh cây tiến trình, CPU/GPU, I/O và kích thước đĩa tạm. Tách Windows máy thử và Windows 4 vCPU |

Đầu bài dùng một nguồn cho ba bản đối chứng là lưu nguyên, chỉ gộp và gộp kèm mã hóa tự động. Báo số MB trước/sau ở từng clip và cả board, tỷ lệ clip được giữ nguyên, lý do giữ nguồn, thông số encoder, chất lượng từng khung, số frame được đo và kết quả A/B. Với Save, ghi riêng từ thao tác phím đến khi archive commit, kể cả lúc cache chưa sẵn. Ghi lại chi phí và chất lượng của bản 1080p/720p hiện tại khi dùng làm đối chứng.

Trước khi bật mặc định, QA đầy đủ trên build Windows. Board nhận giữ đúng hành vi liên quan tài nguyên, playback và annotation. Đo kích thước bộ cài, phụ thuộc, phiên bản WebView2 và tương thích bản cũ. Sau xác minh, commit và push qua origin rồi mở bản thử riêng. Phát hành theo yêu cầu riêng của người dùng.
