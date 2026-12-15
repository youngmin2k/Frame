# Frame · Kiểm chứng thay đổi

## R2 · Kiểm tra 8 giờ sau điều chỉnh lịch phát

Ngày 13–14/12/2026, mã ứng dụng `5653dac`, Windows x64, i7-14700KF, RTX 4070 SUPER và WebView2 158. Chạy `python -B scripts/bench/run.py --cases 1080p --soak-minutes 480 --timeout 300`. Báo cáo `python -B scripts/bench/soak_report.py out/bench/run-3pb3aodx` tại `39e0965` xác nhận 480,04 phút, 494 lần mở, 494 mẫu phát và 494 lần đóng. Có đủ sự kiện kết thúc, không ghi nhận lỗi. Mỗi lượt có khoảng 50 giây nghỉ sau khi đóng board. Mỗi lượt kiểm tra cả 16 video tiến lên, dừng sau khi bỏ chọn, nhả nguồn ngoài vùng nhìn, nạp lại và đóng sạch hàng đợi.

| Phép đo | Trung vị | p95 | Đỉnh |
|---|---:|---:|---:|
| Khởi động nhóm (ms) | 737,35 | 937,1 | 2.161,6 |
| Private MiB cả cây tiến trình, 2.881 mẫu | 868,9 | 1.064,8 | 1.207,6 |
| GPU toàn máy (%) | 10 | 42 | 100 |
| VRAM toàn máy (MiB) | 2.320 | 10.926 | 11.426 |

364 lượt theo nhịp thường, 106 lượt giảm nhịp ngắn, 24 lượt giữ giảm nhịp. Khi khởi động rơi 4.598/152.551 khung (3,014%). Trong các đoạn phát sau khởi động rơi 1.948/593.617 (0,328%), cao hơn 0,075% ở lượt cũ. p95 cũ là 1.522,2 ms nhưng ca chậm nhất cũ chỉ 1.542,1 ms. Tải toàn máy khác rõ rệt, p95 GPU cũ 12%. Không dùng hai lượt này để quy riêng tác động cho lịch phát.

### Đối chiếu tải trước khi mở board

Dùng trung vị GPU toàn hệ thống từ 30–45 giây sau khi đóng board trước. Chia nhóm để kiểm tra sau khi quan sát mức tải thay đổi. Không có mẫu cho lần mở đầu, rơi 2/1.197 khung. Các con số dưới đây mô tả tương quan, không xác định ứng dụng đang dùng GPU.

| GPU trước khi mở | Chu kỳ | p95 mở nhóm (ms) | Khung rơi khi phát |
|---|---:|---:|---:|
| Dưới 30% | 450 | 924,2 | 731/542.084 (0,135%) |
| Từ 30% đến dưới 60% | 31 | 1.884,0 | 951/37.517 (2,535%) |
| Từ 60% | 12 | 2.161,6 | 264/12.819 (2,059%) |

247 lượt đầu rơi 1.700/295.962 khung, 247 lượt cuối rơi 248/297.655. Khi cần đối chứng, chạy lại cùng board với tải đồ họa cố định và so cả tốc độ khởi động lẫn khung rơi. Không tự giảm độ phân giải nguồn.

### Bộ nhớ lúc nghỉ

Trung vị private MiB đo cùng giai đoạn nghỉ theo giờ là 809,35 / 823,65 / 831,40 / 854,70 / 877,00 / 875,55 / 879,60 / 870,25. Giờ cuối cao hơn giờ đầu 60,9 MiB. Riêng tiến trình GPU của WebView2 tăng 43,55 MiB, renderer tăng 5,31 MiB và tiến trình native tăng 2,56 MiB. Đây là private bytes, khác VRAM. Trung vị từng tiến trình không cộng chính xác thành trung vị tổng. Đỉnh đo ở tần suất cao hơn là 1.210,6 MiB.

Trong bốn giờ cuối, trung vị mỗi giờ của cả cây tiến trình dao động 9,35 MiB. Trung vị từng 10 phút của renderer nằm trong 315,74–318,54 MiB. Không thấy mức tăng liên tục ở nửa sau. Dữ liệu chưa loại trừ rò rỉ nhỏ hoặc phân biệt hoàn toàn cache với bộ nhớ chưa được giải phóng.

## R9 · Phát video đồng thời với Blender

Ngày 14/12/2026, `render-w7hbrcss` trên mã ứng dụng tại `90d007b`, Windows x64, i7-14700KF, RTX 4070 SUPER, WebView2 158. Chạy [render_load.py](../scripts/bench/README.md#playback-during-a-blender-render) với Blender 5.2.2 LTS, Cycles OptiX 1280 × 720, 32 mẫu, nghỉ 200 ms giữa hai ảnh. Dùng cùng board theo SHA-256 trong mỗi cặp, bốn chu kỳ mỗi lượt, đổi thứ tự đối chứng ở 4K. Không mở dự án cá nhân.

| Phép thử | Số ảnh render xong | GPU toàn máy p95 | Khởi động nhóm trung vị / tối đa (ms) | Khung rơi lúc mở | Khung rơi khi phát | Đỉnh private Frame (MiB) |
|---|---:|---:|---:|---:|---:|---:|
| 16 × 1080p | 0 | 33% | 678,90 / 715,3 | 28/1.149 | 5/4.820 | 1.222,8 |
| 16 × 1080p cùng Blender | 100 | 95% | 694,85 / 724,0 | 34/1.148 | 3/4.839 | 1.163,4 |
| 4 × 4K cùng Blender | 86 | 95% | 137,85 / 139,3 | 2/149 | 7/1.238 | 1.183,8 |
| 4 × 4K | 0 | 12% | 125,70 / 143,9 | 5/138 | 3/1.238 | 1.208,5 |

Đã kiểm tra 160 lượt hover, mute, pause, tua và quay lại đầu loop. Cả 16 lần đóng board đều trả bộ đếm media, nguồn đã giải mã và hàng đợi về nền. Khi thêm Blender, trung vị mở nhóm tăng khoảng 16 ms ở 1080p và 12 ms ở 4K. Đây là phép thử ngắn, tải theo đợt và không đại diện cho mọi dự án Blender. Chưa lặp 8 giờ với cùng cảnh render.

## R9 · Phát video trên runner Windows 4 vCPU

Ngày 14/12/2026, chạy [GitHub Actions 49335583141](https://github.com/youngmin2k/Frame/actions/runs/49335583141) tại `21ea4dc`. Runner dùng AMD EPYC 9V45, 4 vCPU, 16 GiB RAM, Microsoft Hyper-V Video và WebView2 158. Hai lượt dùng cùng chuỗi tạo video tổng hợp H.264. Lượt thứ hai đặt `--disable-accelerated-video-decode` cho WebView2. Lượt mặc định trên adapter ảo có thể đã dùng CPU để giải mã. Không có bộ đếm decoder để xác nhận chế độ của lượt mặc định.

| Cấu hình | Khởi động nhóm, trung vị / tối đa (ms) | Khung rơi khi mở | Khung rơi khi phát | Private MiB đỉnh |
|---|---:|---:|---:|---:|
| 16 × 1080p mặc định | 736,7 / 741,7 | 35/1.330 | 22/4.831 | 1.092,6 |
| 16 × 1080p tắt tăng tốc giải mã | 731,95 / 875,4 | 33/1.364 | 6/4.829 | 1.085,3 |
| 4 × 4K mặc định | 129,75 / 135,5 | 0/103 | 6/1.261 | 1.145,7 |
| 4 × 4K tắt tăng tốc giải mã | 129,45 / 137,3 | 0/100 | 5/1.260 | 1.118,9 |

Qua bốn chu kỳ mỗi cấu hình, 160 lượt hover, pause, mute, tua và loop. Cả 16 lượt đóng trở về số đếm tài nguyên ban đầu. Phép thử ngắn trên VM cho biết hai đường chạy hoạt động với giới hạn 4 vCPU. Chưa dùng để kết luận về độ trễ dài hạn hoặc GPU tích hợp trên máy vật lý.

## R9 · Các phép thử còn phụ thuộc thiết bị

Kiểm tra lại trên máy chạy bài 8 giờ. Đã xác minh bản chia sẻ trên hai máy ảo Windows độc lập và một máy ảo Ubuntu. Bảng ghi kết quả và các ca còn mở.

| Trường hợp | Điều kiện hiện có | Phép thử tiếp theo |
|---|---|---|
| Máy yếu và ứng dụng đồ họa | Đã đối chứng Blender trên RTX 4070 SUPER, phát video trên Windows VM 4 vCPU và xác nhận engine giải mã của riêng Frame trên RTX 4070 SUPER | Lặp bài 16 video 1080p và 4 video 4K trên máy có GPU tích hợp, rồi đối chiếu bộ đếm theo adapter |
| Hai màn hình khác DPI | Đã chuyển cửa sổ ghim 100% → 150% → 100% trên hai màn hình thật. Camera, vùng chọn, Crop, menu, vị trí Open/Save và Eyedropper đều qua | — |
| Ổ rời | Đã gán lại ký tự ổ trên NVMe và tháo VHDX NTFS trên runner cả khi đang ghi lẫn sau khi đã đóng gói, kiểm tra Save, Recovery, Versions và Library | Chạy hai ca trên ổ NTFS USB dành cho QA bằng [quy trình rút và cắm lại](../scripts/bench/README.md#additional-windows-qa) |
| Đồng bộ hai máy | Đã thử SMB loopback, Dropbox trên một máy và tải placeholder online-only theo yêu cầu giữa hai Windows VM bằng Windows Cloud Files và Syncthing | Lặp lại trên hai máy dùng cùng dịch vụ cloud có quản lý để kiểm tra hành vi của provider đó |
| Bộ gõ và điều khiển Windows | OpenKey nhận mã quét do Windows gửi và ghép đúng tiếng Việt trong Frame. Đã thử Ctrl+Alt+F9 từ tiến trình khác, website công khai, bấm biểu tượng khay bằng chuột và hộp thoại thật | Bộ gõ Telex tích hợp Windows với bàn phím vật lý vẫn chưa được xác nhận |

### Đối chiếu engine giải mã của Frame ngày 15/12/2026

Ở `e2e214f`, kiểm tra Windows GPU Engine chỉ lấy các tiến trình thuộc cây Frame thử nghiệm. Ghép LUID từ bộ đếm với tên adapter DXGI và kiểm tra thuộc tính UMA trên node đầu tiên qua D3D12. Chỉ tính mẫu có cả đầu và cuối nằm trong khoảng phát ổn định 2,5 giây. Chạy hai chu kỳ mỗi cấu hình trên Windows, i7-14700KF, RTX 4070 SUPER và WebView2 158. Mỗi hàng giữ đủ hai khoảng phát có bộ đếm thuộc Frame. Qua các ca hover, tắt âm, tua, loop và đóng board trở về số đếm tài nguyên ban đầu.

| Nhóm | Thiết lập WebView2 | Mẫu có VideoDecode / mẫu của Frame | Đỉnh VideoDecode | Khung rơi / tổng khung | CPU toàn bài | Private RAM đỉnh |
|---|---|---:|---:|---:|---:|---:|
| 16 × 1080p | Mặc định | 7/7 | 55,324% | 2/2.414 | 15,844 giây | 1.178,2 MiB |
| 16 × 1080p | Tắt tăng tốc giải mã | 0/8 | — | 0/2.422 | 70,016 giây | 1.649,3 MiB |
| 4 × 4K | Mặc định | 8/8 | 59,378% | 1/621 | 14,188 giây | 1.194,8 MiB |
| 4 × 4K | Tắt tăng tốc giải mã | 0/7 | — | 1/644 | 54,703 giây | 2.421,7 MiB |

Ở chế độ mặc định, toàn bộ hoạt động VideoDecode quan sát được trong các khoảng này thuộc RTX 4070 SUPER với LUID `00000000:0000f398`, GPU số 0, engine số 2. Khi yêu cầu tắt tăng tốc giải mã, GPU đó vẫn có hoạt động 3D và Copy. Cột đỉnh đo một engine của riêng Frame. Các số CPU và RAM gồm toàn bài, kể cả các thao tác điều khiển. Phép đo ngắn chưa đại diện cho phiên phát dài. Máy này chưa có GPU tích hợp để chạy đối chứng. [Cách chạy và đọc kết quả](../scripts/bench/README.md#gpu-engine-attribution-during-playback)

Qua 138 kiểm thử Rust, 77 JavaScript và 15 Python. Chạy lại hai board `100` và `mixed` bằng cấu hình mặc định của benchmark, khớp SHA-256 của cả 228 tài nguyên và xác nhận báo cáo GPU chỉ xuất hiện khi bật phép đo.

#### Đối chứng trên Windows VM 4 vCPU

Lặp bài tại `e2e214f` trên runner AMD EPYC 7763, RAM 16 GiB, adapter Microsoft Hyper-V Video. Bộ đếm Windows và phép liệt kê DXGI đều hoạt động. Các mẫu có hoạt động của Frame phủ đủ 16 khoảng phát ổn định. [GitHub Actions 49387568829](https://github.com/youngmin2k/Frame/actions/runs/49387568829) · [Dữ liệu benchmark](https://github.com/youngmin2k/Frame/actions/runs/49387568829/artifacts/16809980562)

| Nhóm | Thiết lập WebView2 | Khoảng phát có mẫu | Mẫu có VideoDecode / mẫu của Frame | Khởi động nhóm, trung vị / tối đa (ms) | Khung rơi khi phát |
|---|---|---:|---:|---:|---:|
| 16 × 1080p | Mặc định | 4/4 | 0/14 | 702,05 / 724,2 | 35/4.682 |
| 16 × 1080p | Tắt tăng tốc giải mã | 4/4 | 0/15 | 818,65 / 1.518,3 | 34/4.710 |
| 4 × 4K | Mặc định | 4/4 | 0/15 | 134,45 / 136,8 | 15/1.255 |
| 4 × 4K | Tắt tăng tốc giải mã | 4/4 | 0/15 | 134,55 / 136,2 | 28/1.249 |

Cả hai chế độ hoàn thành các ca hover, pause, tua, loop và kiểm tra tài nguyên khi đóng board. Cả 59 mẫu có hoạt động của Frame chỉ ghi nhận engine 3D trên Microsoft Basic Render Driver được DXGI gắn cờ phần mềm, LUID `00000000:00005c1e`. DXGI cũng liệt kê adapter ảo mang cùng tên, LUID `00000000:00005b8d`, báo UMA và 0 MiB bộ nhớ video riêng. Không có mẫu ổn định nào của Frame trên adapter đó. Kết quả xác nhận giới hạn quan sát của VM. Đường giải mã mặc định trong VM và hành vi trên GPU tích hợp vật lý vẫn chưa được xác định.

### Bộ gõ Telex trên Windows Server ngày 15/12/2026

- Lượt đầu kích hoạt bộ gõ Vietnamese Telex trong tiến trình Frame. WebView2 158 nhận 17 sự kiện phím và 15 sự kiện nhập do hệ điều hành gửi, Ctrl+Enter chốt note, chưa có sự kiện ghép chữ. Note lưu `tieengs vieetj` thay vì “tiếng việt”. Hồ sơ Windows trên máy người dùng vẫn chỉ có cấu hình tiếng Anh ban đầu. [Lượt thử Telex](https://github.com/youngmin2k/Frame/actions/runs/49349010707)
- Khi kích hoạt Telex cho toàn phiên máy ảo, cả luồng Frame và luồng WebView2 đang nhận phím đều báo ngôn ngữ `0x042A`. Note vẫn lưu `tieengs vieetj` với 0 lượt ghép chữ và ô `EDIT` chuẩn của Windows trên cùng desktop cũng nhận chuỗi ASCII. Kết quả giống nhau với phím ảo qua `keybd_event` và mã quét qua `SendInput`. Chưa xác nhận Telex qua bàn phím thật và chưa thấy khác biệt giữa note Frame với ô nhập chuẩn trong phép thử này. [Lượt đối chứng](https://github.com/youngmin2k/Frame/actions/runs/49351324906) · [Lượt dùng mã quét](https://github.com/youngmin2k/Frame/actions/runs/49352696524)
- Qua bài OpenKey 2.0.5 RC ở `efc326d` trên Windows Server và WebView2 158. Runner giữ layout tiếng Anh, gửi mã quét của `tieengs vieetj` qua Windows và để OpenKey ghép dấu. Note nhận 39 sự kiện phím và 37 sự kiện nhập do hệ điều hành gửi. Ctrl+Enter chốt đúng “tiếng việt”. Ô `EDIT` chuẩn của Windows cũng nhận đúng chuỗi. OpenKey đưa chữ đã ghép vào note mà không phát `compositionend`. Lượt này xác minh bộ gõ OpenKey, với bàn phím được mô phỏng ở tầng Windows. [Lượt thử OpenKey](https://github.com/youngmin2k/Frame/actions/runs/49365773369)

### Hai màn hình khác DPI và bấm khay ngày 15/12/2026

- `windows_interactions.py --monitors` chạy trên hai màn hình Dell 1920 × 1080 với WebView2 158. Cửa sổ ghim đi theo vòng 96 → 144 → 96 DPI, giữ camera và thẻ chọn. Menu Selection nằm trong vùng nhìn thấy ở cả ba lượt. Phím mũi tên thu được khung Crop, hủy Crop giữ nguyên ảnh. Tám hộp thoại Open/Save được xác nhận nằm trên cửa sổ cha, cùng màn hình với cha và có cùng DPI. Tất cả được hủy trên board tổng hợp. Đã trả màn hình phụ về 100% và đóng tiến trình thử.
- Runner tìm biểu tượng Frame qua tên hiển thị trong Shell, bấm bằng chuột và xác nhận Windows bỏ xuyên chuột, trả alpha về 255/255 và gỡ biểu tượng khỏi khay. [Lượt bấm khay](https://github.com/youngmin2k/Frame/actions/runs/49351920829)
- Bấm Eyedropper trong bộ chọn màu nền note rồi bấm vào ba ô màu trên Windows ở 100% → 150% → 100%. Đo trước một pixel ở tâm mỗi ô bằng `BitBlt` trong cửa sổ thử sau khi giao diện hiển thị ổn định và đưa con trỏ ra ngoài ô. Eyedropper trả lần lượt `#4162E3`, `#CA3B73`, `#379465`, đều trùng với pixel đo độc lập. Giá trị HEX, màu preview, giá trị gửi đến lệnh sao chép và màu nền note sau Apply đều khớp. Lệnh sao chép được ghi trong tiến trình thử để giữ clipboard của người dùng. Phép đối chiếu dùng RGB Windows hiển thị sau khi áp dụng profile màu, vì các màu khai báo trong CSS có thể khác màu hiển thị. Đã trả màn hình phụ về 100% và mở lại preview Frame.

### Đường dẫn ổ đĩa biến mất ngày 15/12/2026

- Phép thử `disconnected_drive_preserves_board_and_recovers_edits` tái hiện lỗi Windows để lại tệp đóng gói tạm khi ký tự ổ biến mất ngay trước lúc ghi đè. Frame giờ tạo tệp tạm trong thư mục đích đã phân giải. Trước khi ghi, Frame kiểm tra đích vẫn trỏ đến thư mục đó. Nếu ký tự ổ trỏ sang thư mục thứ hai, thao tác đang dở bị từ chối cả khi tên file đích còn trống.
- Bản sửa qua các ca mất ổ trước và sau khi đóng gói, Recovery lưu bản sao khi ổ vắng, nối lại và lưu bằng revision ban đầu, Library tìm lại thẻ, Versions mở lại bản trước. Đối chiếu SHA-256 của hai board trước thao tác và của ảnh PNG, video trong bản khôi phục, bản lưu lại và bản lịch sử. Kiểm tra vị trí thẻ, Section, note, loop và URL nguồn. Dọn thư mục và ký tự ổ thử sau khi chạy. Đây là mô phỏng Windows với hai thư mục tạm. Kiểm tra Library dùng thêm bước làm thư mục đã phân giải mất truy cập.
- Trên Windows runner, tháo VHDX NTFS sau khi Frame đã tạo tệp đóng gói tạm. Khi volume vắng, lưu bản sao từ Recovery trên ổ hệ thống. Sau khi gắn lại, board gốc khớp SHA-256 `e6b445c25f36bfd5b8425dc5b9ab271ce00987734a6ad159bb65554193224ead`, Library quét lại được và lần lưu tiếp theo giữ đủ nội dung. Versions mở lại bản trước. Tệp đóng gói tạm vẫn còn sau khi gắn lại và phải dọn trong bài thử. [Kết quả trước khi sửa dọn tệp](https://github.com/youngmin2k/Frame/actions/runs/49357855741)
- Bản `29010e3` theo dõi tệp đóng gói tạm trên Windows trong profile cục bộ. Trước lần đóng gói tiếp theo tại cùng thư mục đã phân giải, Frame kiểm tra đúng volume và định danh tệp trước khi dọn. QA cục bộ xác nhận giữ nguyên tệp chưa từng theo dõi, tệp của tiến trình đang lưu và tệp mới đặt vào tên của tệp tạm cũ. Hai tiến trình lưu cùng lúc chỉ còn hai tệp đang sử dụng sau khi một tiến trình trước đó thoát đột ngột. Sau khi lưu xong số tệp tạm về 0. Qua 136 bài Rust mặc định và hai bài chạy riêng cho ký tự ổ và SMB, 76 JavaScript, 11 Python và build Windows x64. Đã mở bản thử `6C1C63B9D2D215C079E5E2EE1DC6D1F9DF135B93FE9E96F8ACB1BF76CAEE0F34`.
- Lượt xác nhận tháo VHDX thành công, tệp tạm vẫn còn ngay sau khi gắn lại và Frame tự dọn ở lần lưu tiếp theo. SHA-256 board trước khi tháo và sau khi gắn lại trong lượt này là `98e779316e456e76531588dfac4aef91d914c8164b556cfc14dc953260672cc8`. Đã đối chiếu bản sao Recovery tạo khi volume vắng, nội dung sau khi lưu lại, thẻ Library và bản trước trong Versions. Còn kiểm chứng rút ổ vật lý. [Kết quả sau khi sửa](https://github.com/youngmin2k/Frame/actions/runs/49361053391)

### Ngắt ổ NTFS trong lúc ghi ZIP ngày 15/12/2026

- Runner tháo VHDX khi gói đã ghi 103 byte và chưa có tài nguyên thứ hai hoặc manifest. Bản debug của thư viện ZIP dừng tại kiểm tra vị trí tệp thấp hơn đầu dữ liệu của tài nguyên đang ghi. Ca tháo ổ sau khi ghi xong gói vẫn qua. Kiểm tra riêng vị trí và chiều dài đã ghi ở `59f0299` chưa chặn được lỗi khi thư viện ZIP thử hoàn tất lần nữa sau lỗi ghi tiêu đề. [Lượt tái hiện](https://github.com/youngmin2k/Frame/actions/runs/49374314586) · [Lượt thử kiểm tra vị trí](https://github.com/youngmin2k/Frame/actions/runs/49375911462)
- Bản `b50f57b` giữ lỗi I/O đầu tiên làm kết quả lưu và chặn thao tác tiếp theo trên tệp tạm đã lỗi. Qua 138 kiểm thử Rust mặc định, gồm ca seek trả sai vị trí và ca lỗi ghi sau khi ZIP đã đưa con trỏ về tiêu đề, cùng 77 kiểm thử JavaScript và 11 Python. Hai bài Tauri `100` và `mixed` xác minh SHA-256 của 228 tài nguyên trên bản kiểm tra vị trí. Lặp `mixed` trên bản cuối, khớp đủ 128 tài nguyên và qua thao tác năm tab, lật trang PDF, phát video, xoay 3D. Đã mở bản thử Windows có SHA-256 `7A5136E462368DB4F6844F09533F8FA82F039CC7F60373AEF1065702AE76F678`, đóng preview cũ và dọn dữ liệu thử.
- Hai runner Windows xác nhận đã tháo VHDX. Ca đang ghi trả lỗi Windows 21 trước khi thay board và giữ nguyên SHA-256 `db4921ba594160d6b2371279a4128be5a2397d71a87743958283b73895655f6f`. Ca đã đóng gói giữ nguyên SHA-256 `051e2df0575c3a2be9a78deee1ffd335eb199fc5821adb261aad660a4869ff7a`. Cả hai lưu được bản sao từ Recovery khi ổ vắng. Sau khi gắn lại, lần lưu tiếp theo tự dọn tệp tạm bỏ dở, Library tìm lại được thẻ và Versions mở được bản gốc. Đã đối chiếu dữ liệu board và SHA-256 ảnh, video trong bản khôi phục, bản lưu tiếp theo và bản lịch sử. Còn thử trên ổ rời vật lý. [Kết quả hai ca](https://github.com/youngmin2k/Frame/actions/runs/49377355263)
- Ở `4c0137e`, hai ca VHDX và quy trình USB dùng chung phần kiểm tra trong thư mục tổng hợp có UUID. VHDX qua cả hai ca. Board gốc giữ nguyên SHA-256 `26eb0b45b5aaa0e9576bf654d965d3df8e95f6f6ced8660bc0916360f3103cd1` khi đang ghi và `dbd895f5f10ea64f37158ba79d66e0020c5dca19769afcf19466c3362c6db960` sau khi tạo xong tệp tạm. Cả hai tự dọn tệp tạm khi lưu lại. Qua 138 kiểm thử Rust mặc định. Máy hiện tại chỉ có SSD NVMe và bước kiểm tra USB từ chối ổ hệ thống trước khi tạo thư mục thử. Đã đối chiếu thêm điều kiện ổ trống, NTFS, đúng định danh và một phân vùng dữ liệu bằng mô phỏng đầu vào. Còn chạy toàn bộ quy trình trên USB vật lý. [Kết quả VHDX sau khi dùng chung mã kiểm thử](https://github.com/youngmin2k/Frame/actions/runs/49382453767)

### Mở và lưu trong Dropbox ngày 15/12/2026

- Tạo hai board tổng hợp riêng trong Dropbox trên Windows. Dùng lệnh Make online-only của Dropbox, đo 1.845.035 byte logic và 0 byte cấp phát cục bộ, rồi mở bằng renderer và IPC trong profile thử riêng. Frame tải đủ ảnh nguồn 960 × 640 và note tiếng Việt. Ở bản trước, lưu lần đầu thành công nhưng lần tiếp theo báo xung đột sau khi Dropbox thay đổi NTFS ChangeTime. Dữ liệu trên đĩa vẫn là lần lưu đầu.
- Bản sửa lưu SHA-256 của gói trong mã revision cho thư mục đồng bộ được Windows đăng ký. Khi metadata khác, chỉ tiếp tục nếu tệp ổn định trong lúc đọc và SHA-256 còn khớp. Chỉ các board trong thư mục đồng bộ cần thêm lượt đọc tuần tự để lấy dấu vân tay lúc mở và lưu. Đường lưu thông thường giữ kiểm tra metadata.
- Trong lần thử lại với Dropbox, board bắt đầu ở trạng thái online-only. Sau lần lưu thứ nhất, ChangeTime đổi từ `134417477893452055` sang `134417477894132759`, còn SHA-256 gói vẫn là `661311b7ddd6d65b3c0e4f726c5ff78bd24854f4f7681418556c1aa0845c94b8`. Lần lưu thứ hai thành công, mở lại có đúng vị trí ảnh và note. Versions giữ được bản trước.
- Ca đối chứng thay tệp bằng một board có note khác, giữ nguyên kích thước và mtime. Frame từ chối lần lưu dựa vào bản cũ, giữ SHA-256 của bản thay thế `2eb83c2c165b01b20f5facef318c7b9b208624a4edc4d800b524fe88fb5be150`. Cả hai ca giữ SHA-256 ảnh nguồn `ff216fdc6d6b9f9bdfaf1b0cd339341081776cdfeb0f956a7102c757a34bcd8f`. Đã kiểm tra 137 bài Rust mặc định và hai bài riêng cho ký tự ổ và SMB, 76 JavaScript và 11 Python. Bài trên Dropbox chỉ dùng một máy Windows.
- Chạy lại ba lần với board 10.000 JPEG trên ổ NVMe tại `0995b36`. Ảnh đầu xuất hiện sau 282,9–298,8 ms khi dùng profile mới và 80,2–93,0 ms khi mở lại. Fit All đến lúc kiểm tra được pixel hiển thị mất 1.072,2–1.090,4 ms. p95 pan và zoom trên toàn cảnh tối đa 16,9 và 16,8 ms. Qua cả ba lượt đối chiếu SHA-256 của 10.000 ảnh và chặn lần lưu sớm. Đây là board cục bộ, nằm ngoài thư mục đồng bộ.
- Sau bản sửa Dropbox, chạy lại ca tháo VHDX NTFS ở `0995b36`. Runner xác nhận đã tháo ổ khỏi máy ảo, bản gốc giữ SHA-256 `26fd7b1dd6ef97da2af3539e46cc70ddf2ac270d45ed11c33e982669f13d3e84` trong lượt này và lần lưu kế tiếp tự dọn tệp bị bỏ lại. Đã mở bản thử Windows có SHA-256 `31722F97E464A912BA507D2A3F03E07DBA799413470FB389527C006C3CB3FF02`. [Kết quả chạy lại trên Windows](https://github.com/youngmin2k/Frame/actions/runs/49365343073)
- Kiểm tra thêm lệnh Go to của Library khi tab cloud đang mở. Trước sửa, sau lần lưu và quét lại Library, Dropbox chỉ đổi ChangeTime nhưng thao tác báo tab đang mở khác phiên bản. Bản sửa dùng dấu vân tay của tab để đối chiếu nội dung, rồi kiểm tra phiên bản tìm được vẫn trùng lần quét Library. Trong lượt thử Dropbox, SHA-256 board giữ `ad6cad3f247c6b3a3f3a4cbf11e86a95c9732b4d2f1b9b42892a3f772c273639` khi ChangeTime đổi, Go to chọn đúng thẻ ảnh. Lượt đối chứng thay board bằng nội dung khác cùng kích thước và mtime. Library từ chối nhảy tới thẻ trong tab cũ và giữ bản thay thế SHA-256 `824c4e22f2d04dda2977f9f6591d67caf71b14d5beb43a2fa52e76ba5a27d69b`. Byte của ảnh nguồn giữ nguyên trong cả hai lượt.
- Qua 137 bài Rust mặc định, hai bài chạy riêng cho ký tự ổ và SMB, 77 JavaScript và 11 Python. Đã mở bản thử Windows có SHA-256 `5A27A8E23F49D6D233B5059DA7C53A14C8F0C1C6C56ECB63CDF303E0CE2BF25D`. Đã dọn board tổng hợp khỏi Dropbox và giữ log của hai lượt thử.

### Bài kiểm tra cloud với hai tiến trình và hai bản sao thư mục

Thêm bài kiểm tra Windows chạy theo hai vai trò. Mỗi tiến trình dùng profile tạm và chỉ thao tác với board trong thư mục thử mang UUID. Tiến trình nhận chỉ mở gói khi SHA-256 đã khớp thông báo. Khi bản mới đến, lần lưu từ phiên bản cũ phải báo xung đột và bản sửa phải lưu được thành file riêng. Máy gửi kiểm tra lại byte media, nội dung cả hai file và bản Versions trước chỉnh sửa. Chế độ hai máy yêu cầu đường dẫn đồng bộ đã đăng ký trong Windows và hai tên máy khác nhau.

Đã chạy thử trên Dropbox trong cùng máy, kiểm tra revision chứa đúng SHA-256 của board gốc. Lượt này giữ board mới nhất `874796e929542820498fd590c787186a688c97e6a58fdb3bc88fdb9b9534e329` và bản sao `98a4faa75c6272eaa7a315dc44f8cbc5cc7f07ae78300f3f75e5f6fc83099077`. Lượt khác dùng hai thư mục độc lập và đưa ba thông báo đến trước file tương ứng, gồm bản đầu, bản cập nhật và bản sao. Cả hai lượt đều chặn ghi đè, giữ nguyên nguồn và mở lại được bản sao. Chế độ hai máy từ chối khi hai vai trò dùng cùng định danh Windows. Qua 137 kiểm thử Rust mặc định và 77 JavaScript. Đã dọn các board tổng hợp. [Cách chạy](../scripts/bench/README.md#cloud-conflict-check-across-windows-clients)

#### Relay Syncthing và xung đột với trình đồng bộ

- Hai runner tự khám phá đã tham gia các relay khác nhau và hết thời gian chờ trước khi trao đổi board. Khi chỉ định cùng bộ relay, Syncthing kết nối và bản gốc đến runner thứ hai. Hai VM có runner ID khác nhau nhưng phép kiểm tra tên máy báo trùng. Bản thử tại `7ffaf4e` ưu tiên UUID SMBIOS để nhận diện Windows guest. [Lượt tự khám phá](https://github.com/youngmin2k/Frame/actions/runs/49392212443) · [Lượt dùng relay chung](https://github.com/youngmin2k/Frame/actions/runs/49394386796)
- Phép thử trên hai thư mục Cloud Files qua relay tái hiện Windows báo lỗi 32 khi Frame thay board lúc Syncthing đang giữ tệp. Kiểm thử với một handle chỉ đọc cũng ghi nhận Windows có thể trả lỗi 5 cho lần thay tệp đó. Ở `0296300`, Frame giữ gói đã staging và thử lại tối đa bốn lần cho hai mã trên trong thư mục đồng bộ. Tổng thời gian chờ tối đa 750 ms. Mỗi lần thử kiểm tra lại revision của file đích. Kiểm thử xác nhận lần lưu tiếp tục khi handle được nhả và không ghi đè nội dung mới được ghi trong lúc chờ.
- Hai client Syncthing trên cùng máy qua relay đã hoàn thành chu trình truyền bản gốc, lưu bản mới, chặn lượt lưu cũ và truyền bản sao riêng. Board mới có SHA-256 `6d4d638be32c5f84adb326effe341763b4756f3ff0d73648b6bf8c6ad36b5c1d`. Bản sao có SHA-256 `35ae45a120505ca9f41c2281b6d83b59b1de60b09a7017de0675ab416b312d45`. Đã xác nhận bản trước chỉnh sửa trong Versions và byte media. Qua 139 bài Rust mặc định, ca mất ký tự ổ, 77 JavaScript và 15 Python. Bản thử Windows mở board tổng hợp trong profile riêng, SHA-256 của bản thử `4E23C4F3A8809CD95FDCEEDC7FC87029A22F936817A380733CF5E53E0DF6F074`.
- Tại `7ffaf4e`, hai Windows runner độc lập qua hết bài kiểm thử và trùng UUID phiên. Bên nhận tải được board ban đầu, mở đúng revision SHA-256, nhận bản chỉnh sửa rồi bị chặn khi lưu từ revision cũ. Bên gửi xác nhận board mới `e984046ae395a4e8e8486b648375f20823f5bead6db58412df0616ecd8ce43e1`, bản sao của bên nhận `58a735ea3d756deaf17e735306d3b356f5ae25c3df23f08fe4236d292822d51f`, byte media và bản Versions trước chỉnh sửa. Cả hai kết nối qua relay, với hai thư mục Cloud Files đã tải đủ dữ liệu. Ca này chưa kiểm chứng placeholder online-only trên hai máy của cùng một dịch vụ cloud. [Lượt qua kiểm thử](https://github.com/youngmin2k/Frame/actions/runs/49396159218)

### Placeholder online-only qua Windows Cloud Files

- Provider QA đăng ký một thư mục NTFS tạm và tạo file .frame có thuộc tính offline. Frame đọc revision qua callback tải dữ liệu thật của Windows rồi mở được tài nguyên. Sau khi Windows đẩy dữ liệu ra khỏi đĩa, provider trả lỗi mạng 388. Save bị chặn, placeholder vẫn offline và thư mục chỉ còn board gốc. Khi có dữ liệu trở lại, Save với đúng nội dung revision cũ thành công và ghi bản trước vào Versions.
- Provider thay board bằng placeholder khác có byte video khác. Khi provider mất mạng, Open và Save báo lỗi, còn Save a Copy dùng tài nguyên của tab cũ. Khi provider hoạt động lại, Save theo revision cũ báo xung đột. Mở revision mới lấy đúng video mới trong khi lease cũ vẫn giữ video cũ. Lần lưu tiếp theo giữ đúng video mới, và các bản Versions khôi phục nguyên byte của cả hai lần trước.
- Đã lặp năm lượt trên Windows cục bộ. Mỗi lượt xác minh SHA-256 của hai gói, nội dung bản sao và trạng thái bỏ đăng ký sync root sau khi thử. Provider chỉ phục vụ gói tổng hợp trong tiến trình thử. Bài này xác minh hành vi Windows Cloud Files khi tải và thay placeholder trên một máy. [Cách chạy](../scripts/bench/README.md#cloud-conflict-check-across-windows-clients)
- Ca riêng ngắt provider sau khi Windows nhận vùng 4 KiB đầu của một gói hơn 256 KiB. Open báo lỗi 388, file vẫn offline và Save As trùng đích bị chặn. Sau khi cấp lại toàn bộ gói, revision có đúng SHA-256 và media chiết xuất trùng từng byte với nguồn. Sync root thử nghiệm đã được bỏ đăng ký.
- Kiểm thử renderer mô phỏng lỗi tải lại và lưu khi provider offline. Tab giữ đường dẫn, package lease, mốc đã lưu và các chỉnh sửa hiện tại. Save As ghi nhận bản sao khi native trả về thành công. Qua 78 kiểm thử JavaScript và 140 Rust mặc định.
- Windows Server 2025 tái hiện lỗi khi thử lưu lại đúng phiên bản cũ sau hydration. Đường kiểm tra save nay lặp phép đọc checksum một lần nếu metadata đổi giữa lần đọc đầu. Kết quả phải ổn định, và SHA-256 vẫn phải khớp phiên bản đang chỉnh. [Lượt tái hiện](https://github.com/youngmin2k/Frame/actions/runs/49414322806)
- Lượt `6213cba` trên Windows Server 2025 đã qua ca retry đúng phiên bản, tải bản mới, chặn ghi đè và phục hồi Versions. Ca tải dở chạy song song thất bại tại bước đăng ký provider với HRESULT `0x80070490`, trước khi mở board. Bản fixture sau đó cấp định danh duy nhất cho từng sync root và chạy hai ca tuần tự. [Log hai ca](https://github.com/youngmin2k/Frame/actions/runs/49416008375/job/152103610835)
- Đã chạy ba lượt trên hai tiến trình Windows cùng máy, có thêm ca board online-only chỉ tải theo yêu cầu. Bên gửi chưa đưa gói vào thư mục đồng bộ khi bên nhận tạo placeholder. Callback của Windows mới gửi yêu cầu, sau đó bên nhận đối chiếu SHA-256 trước khi giao byte cho Windows và kiểm tra lại media mở trong board. Hai tiến trình dùng chung thư mục trong lượt diễn tập này.
- Tại `9f13060`, lặp lại bằng hai sync root NTFS riêng và hai tiến trình Syncthing 2.2.0 nối qua TCP loopback trên cùng máy. Đã qua xung đột khi lưu và tải board theo yêu cầu. Hai bên đối chiếu được SHA-256 `4da212519936444f5de64010e518d2a9845c4591121fe505e59f80d5f8e495e5` của gói được chuyển khi mở placeholder. Đã mở bản thử Frame trong profile riêng sau khi sửa logic revision.
- Trên Windows Server 2025, cả hai ca Cloud Files tuần tự tại `9f13060` đã qua, gồm lưu lại khi hydration hoàn tất và phục hồi sau khi tải dở. Qua relay giữa hai VM, bên nhận mở được board theo yêu cầu và xác minh SHA-256 `028c38f2321459b1b5ca09a19fc98728e5629568b000043c9109616c2824f9d4`. Bên gửi hết thời gian chờ biên nhận cuối vì bên nhận đã dừng trình đồng bộ ngay sau khi ghi biên nhận. Runner nhận nay giữ kết nối đến khi bên gửi công bố kết quả và kiểm tra cả hai cùng xác nhận một SHA-256 trong một phiên. [Lượt phát hiện lỗi vòng đời của bài thử](https://github.com/youngmin2k/Frame/actions/runs/49417001882)
- Lượt `9b96c43` xác minh bên nhận mở được board trên Windows Server. Bộ đọc kết quả Python báo lỗi do so tên vai trò với bên kia. Tại `917c8c9`, đã đối chiếu bộ đọc với kết quả của hai vai trò Rust trong một lượt diễn tập cục bộ. Cùng executable đó chạy lại đạt hai ca Cloud Files. Qua 78 kiểm thử JavaScript và 16 kiểm thử Python. [Log bên nhận](https://github.com/youngmin2k/Frame/actions/runs/49443656362/job/152201647135)
- Lượt `917c8c9` qua đủ ba job. Hai Windows VM xác nhận cùng phiên `9b58d303-9870-450c-a175-a3d7a11b51be` và cùng SHA-256 `3735f79e9631679741fa8348a179be401b2ed9a39faacdab2724947cba53a425` trong log và báo cáo riêng của mỗi VM. Relay truyền board khi Windows yêu cầu tải placeholder và chuyển biên nhận về bên gửi. Bài thử xác minh mở gói, byte media, chặn lưu phiên bản cũ, kiểm tra bản sao bên nhận và xác nhận Versions ở bên gửi. Job build cũng qua các ca gián đoạn tải và lưu lại sau hydration. Provider thử dùng Windows Cloud Files với Syncthing. Dropbox đã được thử riêng trên một máy. [Lượt qua kiểm thử hai máy](https://github.com/youngmin2k/Frame/actions/runs/49444592237)
- Tại `ab4c299`, chạy hai vai trò trên một máy trong thư mục Dropbox Cloud Files riêng. Giữ handle đọc cho phép đọc và ghi nhưng chặn thay tệp. Sau khi Frame đã ghi bản Versions và chờ thêm 170 ms, SHA-256 của board còn đúng bản ban đầu `656afc0dfe0ae0060829a2730e1f2720f64c7e9712b8c14818b4e94249e9eeb0`. Nhả handle rồi xác minh board mới `fd15ba03cec61820a329c49186dd808de7b61bfe3b532cb751354100fa28387c`, lượt lưu từ revision cũ bị chặn và bản sao riêng `358dc357df135187c1e2088d4149f4ec31a2638665f5b61acce6fcda232636ff`. Cả hai vai trò mở được bản tương ứng, kiểm tra byte media và phiên bản cũ. Đã dọn thư mục thử.

### Kiểm tra website và ổ mạng ngày 14/12/2026

- `website-pnv_rvl3` mở [WCAG 2.2](https://www.w3.org/TR/WCAG22/) trong thẻ Frame bằng WebView2 158 trên Windows. Kiểm tra ảnh tĩnh và ảnh trực tiếp 960 px. Gửi Page Down và cuộn qua bộ xử lý của thẻ, xác nhận nội dung WebView thay đổi và camera canvas giữ nguyên. Ctrl+Alt+K chỉ bật Pen sau khi Escape trả focus về canvas. Số WebView con về 0 sau khi dọn board. Kích hoạt sự kiện từ kịch bản kiểm thử, đi qua bộ xử lý canvas và cầu nối native.
- `shared_file_rejects_a_stale_edit_through_smb` dùng một tiến trình đọc qua UNC và một tiến trình ghi bằng đường dẫn cục bộ tới cùng tệp tổng hợp. Hai profile riêng trên cùng máy, dùng SMB có sẵn và ổ NVMe. Sau khi bản mới hiện trên SMB, tiến trình giữ revision cũ nhận Conflict khi lưu. Đã mở lại bản chính và bản sao có nội dung sửa tương ứng, kiểm tra nguyên byte video, vị trí, nhóm, Section, note, loop và URL nguồn. Bản đầu khôi phục được từ Versions. Phép thử xác nhận phát hiện phiên bản cũ khi thay đổi đã hiện trên SMB. Chưa xác minh hai máy ghi đè đồng thời hoặc dịch vụ đồng bộ phát hiện xung đột.
- `run-xksf8uqq` chạy `--cases 100 mixed --overlay`. Khi đặt 80%, alpha Win32 là 204/255 và Windows Shell báo có tọa độ biểu tượng khay của đúng HWND. Sau từng đường thoát, trạng thái xuyên chuột tắt, alpha về 255 và Shell không còn báo biểu tượng. Đường khay gửi thông điệp Win32 tới handler như bài thử trước. Đây là xác minh vòng đời biểu tượng và phản hồi native, chưa bấm bằng chuột trên khay. Hai board giữ đúng SHA-256 của 228 thẻ.
- `interaction-c7pb3v7d` chạy `windows_interactions.py --monitors`. Di chuyển cửa sổ ghim qua hai màn hình và quay lại. Kiểm tra vị trí cửa sổ bằng tọa độ vật lý, hệ số DPI của Tauri và WebView2, camera và thẻ đang chọn. Cả hai màn hình 100%, kết quả `mixedDpi: false`. Lượt chạy cũng chụp đủ 12 trạng thái và xác nhận Save/Open nằm trước cửa sổ cha khi ghim. Không đổi cài đặt hiển thị của máy.

### R5 · Window opacity ngày 14/12/2026

- Đối chiếu [Checkbox](https://supply.family/ui/components/checkbox.md) và [Toaster](https://supply.family/ui/components/toaster.md) với ví dụ trực tiếp của Supply UI. Bản trước bị quy tắc grid của dialog đẩy nhãn xuống dưới. Dùng nhãn `ui-check`, liên kết hướng dẫn thoát với checkbox. Trên cửa sổ 1120 × 760, kiểm tra trực quan checkbox cùng hàng chữ và nhấp được vào nhãn.
- Trên bản Windows x64 có SHA-256 `7F4B2A9DC5DF99A706110D0BDCBDD4A0905062475948B4B6B354CBB2D757FA93`, Ctrl+K → Window opacity → 65% → Click through to other apps → Apply. Xác nhận cửa sổ bán trong suốt và thông báo bật. Gửi Ctrl+Alt+F9 qua Windows, xác nhận cửa sổ đục trở lại, thông báo tắt 100% và mở được Ctrl+K. Đã sửa trường hợp thông báo bật còn hiển thị sau khi thoát. 76 kiểm thử JS qua, gồm hồi quy kiểm tra trạng thái khi mở lại.
- Lượt kiểm tra thứ hai dùng hai tiến trình Frame với board trống. Đặt cửa sổ chính ở 50%, bật xuyên chuột, chuyển focus sang cửa sổ phụ rồi gửi Ctrl+Alt+F9 tới cửa sổ phụ. Xác nhận cửa sổ chính hết trong suốt sau khi đóng cửa sổ phụ, trước khi gửi thêm lệnh tới cửa sổ chính. Công cụ không liệt kê khay hệ thống. Gửi thông điệp Win32 tới handler khay ở lượt trước chỉ kiểm tra được xử lý bên trong.
- Ô Ctrl+K nhận đủ văn bản Unicode “Phối cảnh ánh sáng – đường phố”. Có tiến trình UniKeyNT nhưng hai phím d riêng cho ra dd. Chưa xác định chế độ gõ hoặc mức hỗ trợ của công cụ nhập phím. Không đổi cấu hình bàn phím người dùng.

## R8 · Đối chiếu PureRef

### Kiểm tra trực tiếp với PureRef 2.1.4 ngày 14/12/2026

- Lỗi ban đầu tái hiện bằng `preserves_rectangular_crop_and_original_png`. Bộ đọc từ chối tất cả khung cắt khác toàn ảnh. Hiện chỉ nhận đường chữ nhật khép kín có bốn cạnh nằm trong ảnh. Kiểm thử cắt thiếu byte, đường cong, điểm sai thứ tự, vùng vượt biên, diện tích bằng không, NaN và vô cực. Dữ liệu không được hỗ trợ không bị thay bằng khung bao.
- Chạy [bài đối chiếu](../scripts/bench/README.md#compare-with-pureref-214) tại `puropen-t0_lzgoi` bằng CLI chính thức của PureRef 2.1.4, Tauri và WebView2. Mỗi board thử tạo từ bản sao mẫu MIT 2.1.3, thay bằng ảnh 64 × 48 có các pixel riêng biệt rồi cho PureRef lưu sang tệp 2.1.4 mới. Frame mở bản đã lưu sau khi xóa thư mục nguồn. Không chứa tài nguyên của người dùng.
- Vùng cắt (8, 6) đến (40, 30) cho 32 × 24 pixel, thẻ ở (125, 93,75) với kích thước 500 × 375. Xoay 90° cho 24 × 32 pixel, thẻ ở (406,25, 0) với kích thước 375 × 500. Sau khi lưu và mở lại `.frame`, từng byte của PNG gốc và toàn bộ 768 pixel hiển thị ở mỗi ca khớp nguồn. Đối chiếu thêm với ảnh xuất bằng PureRef. Khi xoay, từng điểm RGB của Frame cao hơn bản xuất PureRef lần lượt 1, 1, 2 mức trên 255, vẫn khớp tuyệt đối với điểm gốc.
- Board nhóm hai tầng và board có nguồn liên kết bị tháo đều được PureRef đọc và lưu lại trước khi kiểm tra. Frame báo lý do và hướng dẫn Save As → Legacy, không tạo board thiếu nội dung. Không nhập nhóm, ghi chú, nét vẽ hay ảnh liên kết ngoài trực tiếp. Kiểm tra lại các mẫu bên ngoài 1.11.1 và 2.1.3, gồm tên đúng loại nội dung trong thông báo. Đọc lại các tệp nguồn sau kiểm tra, không có thay đổi. Qua 141 test Rust gồm 6 ca chạy riêng, 75 JS và 8 Python.

### Đối chứng trước khi thêm hỗ trợ crop 2.1

- Đã chạy thêm [kiểm thử năm file ngoài repo](../src-tauri/src/pur_test_data/README.md) bằng `external_pureref_interop -- --ignored`. Hai file của mnmly ghi phiên bản ứng dụng **1.11.1** trong định dạng **1.10**. Board thứ nhất có một ảnh ở (34,5, −221,5) và một note được báo bỏ qua. Board thứ hai giữ đúng thứ tự lớp của năm ảnh từ hai PNG, ba ảnh tham chiếu lại dữ liệu cũ. So khớp từng byte. Tên mẫu có “rot-90” nhưng ma trận không cho thấy góc xoay này. Kiểm tra 90°, crop một nửa và liên kết ngoài vẫn dựa trên dữ liệu tổng hợp.
- Ba mẫu 2.1.3 có note, nhóm hoặc nét vẽ từ Vacyyyy đều dừng với hướng dẫn Legacy, không tạo board thiếu thẻ hoặc để lại thư mục ảnh. Kiểm tra lại năm file đầu vào sau đọc, không có thay đổi. Không phân phối các mẫu này. Chưa kiểm chứng nhóm lồng nhau bằng file thật.

- Đã kiểm tra [giấy phép MIT của LazyRef](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/LICENSE), tài liệu định dạng và mẫu kiểm thử tại cùng commit. Lưu mẫu 1.10 nhỏ cùng giấy phép trong mã kiểm thử. `cargo test --offline --locked --manifest-path src-tauri/Cargo.toml pur_import::` xác nhận PNG 64 × 48 giữ nguyên 157 byte, đặt tại (0, 0) với kích thước 1.000 × 750, nguồn .pur không thay đổi. Phiên bản định dạng 1.11 được thử riêng bằng mẫu tổng hợp. Tài liệu [PureRef](https://www.pureref.com/handbook/saveload/) cảnh báo lưu Legacy có thể bỏ nhóm và nét vẽ.
- Đối chiếu riêng mẫu 2.1.3 của LazyRef và board 2.1.4 mới tạo bằng [CLI chính thức](https://www.pureref.com/handbook/automation/) trên Windows với hai bản sao icon Frame. Cả hai có trường phiên bản định dạng 2.1. Đối chiếu checksum, đọc dữ liệu tạm trong bộ nhớ và xác nhận thứ tự cột khác nhau. Mẫu 2.1.3 có một ảnh trùng PNG trong mẫu 1.10. Mẫu 2.1.4 có hai thẻ dùng chung một PNG trùng SHA-256 icon, tâm (0, 0) và (512, 0), thứ tự lớp 1 và 2. Chưa có bằng chứng cho 2.0, nhóm lồng nhau, hình vẽ hoặc ảnh liên kết trong 2.x.
- Bổ sung bộ đọc chỉ đọc cho trường hợp PNG nhúng đơn giản trên 2.1.3 và 2.1.4. Dựng lại database trong RAM với SQLite đóng gói, kiểm tra checksum theo định dạng, giữ đường dẫn ngoài ở trạng thái không truy cập. Giới hạn 128 MiB database, 8 MiB thumbnail, 32 MiB mỗi hàng, tối đa 8.192 thẻ và 64 MP mỗi ảnh, cạnh tối đa 16.384 px. Từ chối toàn bộ nếu gặp nội dung chưa hỗ trợ. Phiên bản Release Windows x64 tăng từ 29.445.120 lên 31.696.384 byte.
- `run-8scnjtwo` thử mở qua WebView2 cả 1.10 và 2.1.3, lưu bản sao .frame, mở lại và kiểm tra kích thước ảnh gốc cùng vị trí. Sau khi siết kiểm tra cấu trúc, chạy lại với cả hai file trên và board 2.1.4 tự tạo. Hai thẻ giữ x = −128 và 384, y = −128, 256 × 256, gói chỉ chứa một PNG giống từng byte với `src-tauri/icons/icon.png`. Kiểm tra SHA-256 100 thẻ gốc và đối chiếu file .pur trước/sau. WebView2 giữ khóa lúc dọn thư mục tạm, đã dọn sau khi khóa được nhả. File 2.1.4 cục bộ không đưa vào Git. Mẫu MIT 1.10 và 2.1.3 chạy lại tự động trong case 100. Qua 137 kiểm thử Rust, 74 JS, build UI và native.

## R5 · Kiểm tra trực quan khi trình chiếu tại 0b456f3

- Ở `interaction-83rtcsyf`, bộ đếm là 1/1 nhưng thẻ lân cận vẫn che tên và số thẻ trên bìa Section. Sau sửa, chỉ hiện thẻ hoặc Section đang trình chiếu, kể cả với Quick Peek. Saved Views giữ toàn cảnh của góc nhìn đã lưu.
- `python -B scripts/bench/windows_interactions.py`, `interaction-t88yo9m8`, 12 lần chụp ở 520 × 440 và 1366 × 768, DPI 100%. Đối chiếu ảnh trước và sau với hai trạng thái thu gọn và mở rộng. Bìa đọc được tên, số thẻ, bộ đếm và Exit. Kiểm tra Shift+P, Esc, sự hiện diện của thẻ lân cận sau khi thoát, hộp thoại khi ghim, note và focus như mục R5. `--cases 100 5000 mixed --fit-all --overlay` (`run-pu4x8x9b`) đối chiếu SHA-256 thêm 5.228 lượt thẻ. 74 kiểm thử JS và bản build Windows đạt.

## R8 · Đối chiếu tách nền ở 32 triệu pixel

Chạy `python -B scripts/bench/cutout.py` với bản sao hai model tùy chọn có sẵn, kiểm tra SHA-256 model và runtime trong thư mục tạm. Dùng [scikit-image 0.25.2](https://github.com/scikit-image/scikit-image/blob/v0.25.2/skimage/data/_fetchers.py) gồm ảnh NASA Eileen Collins thuộc phạm vi công cộng và Chelsea của Stefan van der Walt theo CC0, phóng theo tỷ lệ và kéo dài màu mép đến 6.400 × 5.000. Hai mẫu 8.000 × 4.000 còn lại là một hình có viền bán trong suốt và một hình trên nền có màu lệch 10 đơn vị mỗi kênh. Các file đầu vào giữ nguyên SHA-256. Không dùng ảnh riêng hay gửi ảnh cho dịch vụ bên ngoài.

Thử nghiệm so một lần chạy toàn ảnh với bốn phần bằng nhau có thêm 256 px ngữ cảnh mỗi phía ở đường chia. Chỉ lấy tâm, không trộn hai mặt nạ. Thời gian tính từ sau giải mã đến khi có RGBA, gồm khởi tạo ở ảnh đầu. Bộ nhớ là đỉnh private bytes của tiến trình kiểm thử Rust trong bốn ảnh, lấy mẫu mỗi 25 ms. Cột đường nối đo trung bình chênh lệch alpha tuyệt đối ở hai phía của hai đường giữa ảnh, thang 0–255. Cột viền đo sai số alpha tuyệt đối trung bình ở các pixel viền của mẫu nền gần màu. Không có mặt nạ chuẩn cho hai ảnh chụp.

| Cách xử lý | Chân dung / mèo (giây) | Đỉnh MiB | Đường nối chân dung / mèo | Viền nền gần màu |
|---|---:|---:|---:|---:|
| Fast toàn ảnh | 2,21 / 2,12 | 774 | 0,151 / 0,059 | 89,00 |
| Fast chia bốn | 3,11 / 2,94 | 864 | 39,716 / 65,247 | Không tìm được chủ thể |
| Detailed toàn ảnh | 17,91 / 13,98 | 7.143 | 0,175 / 0,008 | 57,83 |
| Detailed chia bốn | 46,28 / 42,84 | 7.302 | 14,116 / 4,091 | 119,24 |

Cả bốn cách ban đầu đều không tìm được chủ thể của mẫu mà RGB giữ nguyên và hình dạng chỉ thể hiện qua alpha. Không triển khai cách chia này hoặc tăng trần 32 MP. Đỉnh private bytes không đại diện cho dung lượng cài đặt hoặc VRAM.

### Sửa đầu vào PNG có độ trong suốt

Trước đây model chỉ thấy RGB nên có thể thấy cả màu ẩn, hoặc nhìn thấy một mặt phẳng màu duy nhất. Nay chỉ ở đầu vào model, Frame ghép từng pixel với nền trung tính tương phản trước khi thu nhỏ. Không tạo thêm ảnh RGBA toàn cỡ. Mặt nạ vẫn áp dụng lên ảnh gốc, không thể tăng độ đục của bất kỳ pixel nào. Ảnh đục hoàn toàn dùng nguyên phép thu nhỏ cũ.

Chạy lại `python -B scripts/bench/cutout.py --whole-only` trên cả tám trường hợp. Hai model đều tìm được hình bán trong suốt 32 MP, Fast mất 2,06 giây và Detailed mất 13,93 giây. Sai số tuyệt đối trung bình trên viền lần lượt 7,19 và 3,67 trên thang 255, toàn mặt nạ là 0,254 và 0,129. SHA-256 đầu vào không đổi. Mẫu nền gần màu vẫn còn sai số viền 89,00 và 57,83. Đỉnh private bytes vẫn cao, 775 và 7.146 MiB. Qua 129/129 kiểm thử Rust gồm kiểm tra thay RGB ẩn, giữ nguồn và so đường xử lý ảnh đục.

## R9 · Tích hợp Windows tại dc3f707

Ngày 13/12/2026, i7-14700KF, RTX 4070 SUPER, Windows x64, WebView2 158, canvas 1120 × 694. Đã chạy `node --test tests/*.test.cjs` (74), `python -B -m unittest discover -s scripts/bench` (4), 127 kiểm thử Rust gồm bài chạy riêng, `npm run build:ui` và `cargo build --release --locked --offline --manifest-path src-tauri/Cargo.toml`. Bản mở cho người dùng ở bd24501, dc3f707 chỉ bổ sung kiểm thử và tài liệu. Kiểm tra giao diện theo mục R5, chưa có ảnh so sánh đa DPI.

`python -B scripts/bench/run.py --full --fit-all --repeat 3 --timeout 300` hoàn thành 27/27 phiên trong profile thử riêng (`run-rf43xr02`). Dùng lại profile trong cùng bộ thử, không xóa cache hệ điều hành. Mỗi ô là trung vị / lượt cao nhất, đơn vị ms trừ bộ nhớ private bytes cả cây tiến trình tính bằng MiB. Đo ảnh đầu trên scene đầy đủ qua Element Timing. Bài này gọi trực tiếp API nên bỏ qua lớp ảnh sớm của lệnh Open, xem R3 để so mốc đó.

| Board | Ảnh đầu | Lưu mới | Pan p95 | Zoom p95 | Private đỉnh |
|---|---:|---:|---:|---:|---:|
| 100 JPEG | 132 / 168 | 18 / 19 | 16,8 / 16,9 | 16,8 / 16,8 | 569 / 574 |
| 500 JPEG | 221 / 231 | 59 / 64 | 16,8 / 16,9 | 17,9 / 18,6 | 374 / 377 |
| 1.000 JPEG | 335 / 350 | 107 / 111 | 16,8 / 16,8 | 17,8 / 18 | 387 / 389 |
| 5.000 JPEG | 1.281 / 1.317 | 517 / 562 | 16,8 / 16,8 | 16,8 / 17,4 | 512 / 516 |
| 10.000 JPEG | 2.634 / 2.807 | 1.008 / 1.520 | 16,8 / 16,8 | 16,8 / 16,8 | 725 / 766 |
| 640 thẻ gần 1 GiB | 668 / 690 | 3.589 / 6.418 | 16,8 / 16,9 | 16,9 / 17,4 | 1.041 / 1.071 |
| 128 thẻ hỗn hợp | 84 / 103 | 31 / 33 | 16,8 / 16,8 | 16,8 / 16,8 | 559 / 562 |

- SHA-256 khớp 52.104 lượt thẻ sau lưu trên bảy loại board. Hai bài chỉ phát video đo riêng. `--cases mixed 5000 --quality --timeout 300` (`run-tw374w_1`) xác nhận thêm 5.128 lượt, snapshot gốc, crop, ICC, bốn thẻ chỉnh sửa và chín điểm ảnh mẫu. Đã thử Undo, Redo, các tab, camera Section, kiểm tra bản lưu cũ và lỗi quyền truy cập.
- Fit All đủ pixel 5.000 ảnh mất 767 / 966 ms và 10.000 ảnh mất 1.038 / 1.173 ms, so với đỉnh 1.978 ms của đợt sau F30. Trung vị lưu board gần 1 GiB từ 1.912 ms lên 3.589 ms. Ba mẫu chưa đủ để quy nguyên nhân.
- Khởi động nhóm 16 video 1080p mất 680 / 722 ms, 4 video 4K mất 136 / 147 ms. Trong khoảng phát ổn định rơi lần lượt 4/3.629 và 5/940 khung. Đỉnh bộ nhớ cao nhất 1.028 và 1.044 MiB. Không kết luận về hiệu năng GPU tích hợp từ máy này.
- Đo lại board gần 1 GiB bằng `python -B scripts/bench/save_stages.py --repeat 3` (`run-k9gh3yv6`). Lưu mới 737 / 1.898 / 748 ms, chưa tái hiện 6.418 ms. Trong chín lần lưu kể cả ghi đè, đóng gói 338–734 ms, sync đĩa 285–3.267 ms, xác minh manifest 1,2–1,8 ms. Ghi đè đầu tiên mất 4.805 ms, riêng lịch sử 3.855 ms. Ghi đè sau đó có lần mất 4.349 ms, riêng sync 3.267 ms. SHA-256 khớp 1.920 lượt thẻ. Giữ cả sync lẫn lịch sử để bảo vệ dữ liệu. Không suy ngược nguyên nhân của lượt 6.418 ms từ bài khác.

## R8 · Kiểm tra sát giới hạn bằng dữ liệu thực truyền

- Bổ sung `--cases 100 --limits --timeout 360` trên ứng dụng 26c32b1 (`run-4nfvbtxv`). WebView2 vẽ và mã hóa sáu PNG. Kiểm tra chữ ký và kích thước trong header trước hộp thoại lưu. Với lề 4 px, đầu ra ở 16.383/16.384/16.385 × 128 px lần lượt rộng 16.383/16.384/16.384 px. Với 7.999/8.000/8.001 × 8.000 px, đầu ra rộng 7.999/8.000/8.000 px. Chỉ giảm sau xác nhận, giữ lề. Đóng ngay khi bấm xuất không gửi blob cho hộp thoại lưu, scene và revision giữ nguyên. Đỉnh private bytes 1.748,8 MiB, có phiên đo video riêng cùng chạy.
- Thử cả đường đọc dữ liệu Pinterest trong Rust và đường tạo Section trong WebView2. Dùng feed mô phỏng và ảnh local, không đo giới hạn do máy chủ thực trả về. 499/500/501 Pin cho 499/500/500 thẻ, đúng tên Section. Trường hợp cuối báo một mục ngoài feed. Hủy trước khi chèn, thử lại không đổi revision và Undo xóa đúng một Section. Qua kiểm tra OCR Windows nhận diện FRAME, xác nhận kích thước ảnh tách nền, xuất thu nhỏ và SHA-256 của 100 thẻ sau khi lưu.
- 133/133 kiểm thử Rust kể cả bài tùy chọn. PNG có chunk phụ hợp lệ tại 160 MiB trừ một byte, đúng và cộng một byte. EPUB thử riêng tài nguyên sau giải nén ở 192 KiB CSS, 2 MiB markup, 3 MiB ảnh và ngân sách nhúng 9 MiB, mỗi mốc có cả hai phía cách một byte. Các kiểm tra tài nguyên bên trong dùng bộ đọc ZIP và bộ tính ngân sách, không yêu cầu WebView2 vẽ tài liệu quá hạn mức.

Windows, `cargo test --offline --locked --manifest-path src-tauri/Cargo.toml -- --include-ignored --test-threads=2` đạt 127/127. Các bài tốn dung lượng chạy khi có `--include-ignored`, dùng thư mục tạm riêng tự hủy.

- Đọc một EPUB hai chương tại 23.999, 24.000, 24.001 mục ZIP. Thử riêng ở 384 MiB trừ một byte, đúng hạn mức và cộng một byte. Đọc được hai trường hợp đầu trong từng nhóm, trường hợp cuối báo đúng nguyên nhân. Lượt đầu tạo mẫu sai 548 byte do ghi lại thư mục ZIP. Đã thay bằng điều chỉnh riêng độ dài comment và xác minh kích thước thực trước khi gọi bộ đọc.
- Truyền 2.304 MiB qua HTTP loopback, có chữ ký PDF và PNG tổng hợp. Kiểm tra đường nhập tài liệu 256 MiB và đường chia sẻ 512 MiB, cả hai ở ngưỡng ±1 byte và bằng. Dưới và bằng có Content-Length, đối chiếu kích thước file đã ghi. Trên mức dùng chunked không báo trước dung lượng. Tài liệu quay về lưu link, chia sẻ báo quá 512 MiB, cả hai thư mục sạch và không cấp quyền đường dẫn tạm. Đây là kiểm tra truyền và lưu, không phải giải mã tài liệu hay hình ảnh có dung lượng tương đương.
- Đọc PNG thật 7.999, 8.000, 8.001 × 4.000 và cạnh dài 16.383, 16.384, 16.385 px trước tách nền. Chặn đúng hai trường hợp quá giới hạn, file nguồn giữ nguyên từng byte. Chưa đo suy luận model ở bước này. OCR nhận buffer Gray8 đầy đủ ở 1.999 và 2.000 × 1.600, từ chối ở 2.001 × 1.600. Thử riêng 2.303, 2.304 và 2.305 × 100, xoay cả hai chiều và truyền thiếu một byte. Đây là kiểm tra đầu vào IPC.

## R2 · Tách số đo khởi động nhóm

### Điều chỉnh nhịp khởi động 16 video 1080p

Hai lần chạy `python -B scripts/bench/run.py --cases 1080p --soak-minutes 60 --timeout 300` trên Windows, WebView2 158. Cả hai kết thúc với 62 chu kỳ và có đủ dấu mốc đóng board. Dùng `python -B scripts/bench/soak_report.py out/bench/run-…` để tổng hợp. Có công việc phát triển, kiểm thử và đánh giá model CPU chạy đồng thời ở một số đoạn. Đây là hai lượt trên cùng máy, chưa phải thí nghiệm cô lập.

| Chỉ số | Trước · run-rslozgtm | Sau · run-j83ralv6 |
|---|---:|---:|
| Khởi động nhóm, trung vị / p95 / tối đa (ms) | 733,15 / 1.507,6 / 1.534,8 | 717,4 / 933,2 / 941,9 |
| Giảm nhịp một đợt / giữ 900 ms | 0 / 16 | 12 / 0 |
| Khung rơi lúc khởi động | 495/22.323 (2,22%) | 493/18.865 (2,61%) |
| Khung rơi sau khởi động | 59/74.875 (0,079%) | 63/74.806 (0,084%) |
| Private MiB khi nghỉ, trung vị từng 10 phút | 783,15 / 824,4 / 824,1 / 843,3 / 845,4 / 820,15 | 783,4 / 796,85 / 803,55 / 819,95 / 807,8 / 820,0 |

Trước sửa, cả 16 lần chậm đều trùng với 1–2 khung rơi trên 12–24 khung quan sát. Lịch mới vẫn giảm nhịp ngay. Chỉ giữ 900 ms khi lặp lại, mất nhiều khung, bộ nhớ JS cao hoặc bộ hẹn giờ trễ. Giữ nguyên chế độ tiết kiệm. p95 giảm 38,1%. Số khung rơi trung bình lúc khởi động mỗi chu kỳ là 7,98 và 7,95. Tỷ lệ rơi tăng trong cửa sổ khởi động ngắn hơn, chưa có bằng chứng giúp giảm rơi khung. Bộ nhớ nghỉ tăng 36,6 MiB giữa khoảng đầu và cuối trên bản mới, cần đối chiếu dài hơn.

`run-uq6b0qit` trên lịch mới qua bốn chu kỳ mỗi cấu hình, 80 lượt hover, tắt tiếng, pause, tua và quay lại đầu loop. Đóng sạch cả tám lượt. 1080p mất 666,3–732,2 ms, rơi 25/1.138 khung lúc khởi động và 5/4.835 khi phát, đỉnh 1.178,4 MiB. 4 video 4K mất 122,8–134,9 ms, tương ứng 5/144 và 4/1.237, đỉnh 1.222,9 MiB. Loại lượt dở `run-1wozy70k`. Qua 75 kiểm thử JS, 6 Python, 132 Rust mặc định và 6 Rust chạy riêng. Build UI và Tauri release cục bộ thành công.

### Trước khi điều chỉnh

- `run-sotum_v3` chạy `--cases 4k 1080p --lifetime-cycles 8 --timeout 300` trên mã ứng dụng bd24501. Lượt trước dừng giữa chừng khi thử 4K được loại khỏi tổng. Chỉ bản benchmark ghi mẫu quyết định giảm nhịp phát và bộ đếm lúc bắt đầu chọn nhóm vào events.jsonl. Chưa thay đổi lịch phát.
- 4 video 4K khởi động nhóm trung vị 130,2 ms, chậm nhất 148,4 ms, rơi 10/295 khung lúc khởi động và 18/2.476 khung trong 2,5 giây sau đó. 16 video 1080p tương ứng 683,3 ms, 709,6 ms, 61/2.274 và 7/9.616. Đỉnh private bytes lần lượt 1.209,2 và 1.174,6 MiB. Có chạy kiểm thử Rust cùng lúc trong một phần lượt 1080p. Không so tốc độ trực tiếp với đợt chạy riêng.
- 160 lượt hover, tắt tiếng mặc định, dừng, tua tới 80% và kiểm tra quay lại mốc 5% sau 85%. Đã kiểm tra bộ đếm sau cả 16 lần đóng. Không bắt được lần tự giảm nhịp nào trong mẫu này, chưa kết luận nguyên nhân các lượt trên 1,5 giây trước đó.

## R6 · Lưu chỉ mục hình ảnh Library

- Lưu đặc trưng tìm kiếm khi dùng lọc ảnh, Favorites hoặc Similar, theo SHA-256. Chỉ mục IndexedDB phiên bản 1 có tối đa 50.000 khóa phiên bản thẻ và 50.000 bản ghi nội dung, tối đa 6 màu và 112 giá trị cạnh mỗi ảnh. Không lưu ảnh gốc, đường dẫn, ghi chú hoặc URL vào chỉ mục này. Nút Rebuild index xóa và tạo lại theo nhu cầu. Nếu không truy cập được IndexedDB, vẫn tìm được trong phiên. Ảnh ngoài gói phải đọc lại để đối chiếu hash, vì file gốc có thể được sửa độc lập. Không thay cấu trúc .frame.
- Windows WebView2 158, `python -B scripts/bench/library_visual.py --count N`, mỗi lượt mở dùng tiến trình mới, cùng profile thử, JPEG tổng hợp 64 × 40, 100 ảnh mỗi board. Không xóa cache hệ điều hành. Số liệu tính bằng ms, bộ nhớ là private bytes đỉnh của nhóm tiến trình. Cột mở hàng đo từ lúc mở hộp thoại sau lượt quét đo riêng đến hai nhịp vẽ khi 7 kết quả đã có, gồm quét lại. Cột lọc bao gồm thời gian dựng hoặc nạp đặc trưng, lọc hướng ngang và hai nhịp vẽ. Truy vấn chữ là trung vị 9 lần trên metadata trong RAM. Không cộng các cột thành thời gian mở ứng dụng.

| Thẻ và lượt | Quét | Lập chỉ mục chữ JS | Truy vấn chữ | Mở hàng | Lọc ảnh | Đỉnh MiB |
|---|---:|---:|---:|---:|---:|---:|
| 10.000 lần đầu | 654,5 | 6,5 | 0,3 | 116,3 | 17.483,2 | 394,4 |
| 10.000 mở lại | 70,4 | 6,4 | 0,3 | 101,1 | 149,4 | 295,5 |
| 50.000 lần đầu | 2.794,4 | 33,3 | 0,8 | 409,6 | 105.134,5 | 629,0 |
| 50.000 mở lại | 352,5 | 32 | 0,9 | 385,5 | 582,9 | 530,1 |

- `visual-66ylusi8` đo 10.000 trước điều chỉnh ở giới hạn. `visual-g2zsqwk4` bắt lỗi chỉ còn 49.901 khóa đang dùng sau khi đổi tên ở giới hạn 50.000. Đã sửa để loại khóa cũ trước khi thay, giữ đặc trưng còn dùng. Chạy lại `visual-pxrtkb8k` đủ 50.000 thẻ. Đổi tên và chuyển thư mục một board làm Windows đổi revision. Đọc hash 100 ảnh, giải mã lại 0, bộ lọc mất 833 ms. Khi mở tiếp, cả 10.000 và 50.000 đều không hash hay giải mã lại cho chỉ mục. Vẫn cần vẽ thumbnail kết quả. Thư mục IndexedDB tại lần mở lại tương ứng khoảng 11,6 và 53,1 MB, phụ thuộc việc thu gom đĩa của WebView2.
- `visual-d6bbjazi` thay một ảnh trong gói 100 thẻ, chỉ giải mã lại đúng 1, đổi digest của thẻ đầu. Khi yêu cầu dựng lại, tạo đủ 100 đặc trưng và SHA-256 gói không đổi. `run-dwxa710h` xác minh Favorites, so sánh, lọc, tương đồng, Undo sau xóa, 5 tab và SHA-256 228 thẻ. 73 kiểm thử JS và 120 kiểm thử Rust qua.
- `visual-g6ak_88s` kiểm tra lại Favorites, Compare và bộ lọc đã lưu qua 5 lần khởi động. Hai ảnh có pixel giống nhau và hash khác nhau nhờ comment JPEG. Favorite của ảnh cũ không chuyển nhầm sang nguồn mới. Compare hiển thị đúng tên cả hai thẻ, khôi phục được bộ lọc ngang. Kiểm thử Rust thay BMP liên kết ngoài bằng ảnh cùng kích thước, phát hiện đúng SHA-256 mới khi file board không đổi, báo thiếu khi bỏ ảnh. Mô phỏng mất ổ bằng đổi tên thư mục, chưa dùng ổ rời vật lý.
- `cargo test --locked --offline --manifest-path src-tauri/Cargo.toml -- --include-ignored` qua 123/123. Thử 1.999/2.000/2.001 board và 49.999/50.000/50.001 thẻ. Kiểm tra PNG hai chiều 16.383/16.384/16.385 px, BMP hợp lệ tại 24 MiB trừ một byte, đúng giới hạn và cộng một byte, PNG RGBA 6.143/6.144/6.145 × 4.096 px. Chặn buffer đầu ra vượt 96 MiB trước khi chuyển decoder sang DynamicImage, vẫn nhận ảnh bằng giới hạn. Đây là giới hạn một buffer, không phải toàn bộ RAM của decoder. Kiểm thử JS màu gần đúng và bỏ qua RGB trong vùng trong suốt qua `tests/visual.test.cjs`.

## R5 · Tách mã theo hành vi

- **File và phiên tab.** Trước khi tách, 8 ca lưu, mở, khôi phục và 2 ca Save all qua. Thêm ca từ chối mở tab sau khi nhận gói cho Recovery và Versions, cả hai tái hiện việc không trả lease. Hai ca khác tái hiện nguồn Library thay đổi khi đang lưu và chỉnh sửa bị ghi đè lúc chờ Reload. Sau sửa, cả 61 kiểm thử JS qua. `board-files.js` quản lý các thao tác file, renderer giữ việc dựng thẻ, hiển thị hộp thoại và cập nhật trạng thái phiên. Khôi phục thiếu thẻ vẫn giữ snapshot cũ.
- **Windows.** `python -B scripts/bench/run.py --cases 100 mixed --overlay --timeout 300` (`run-cou4e9sd`) kiểm tra SHA-256 đủ 228 thẻ, chuyển 5 tab, hủy đóng, lịch sử, xung đột, phiên bản ghim, Quick Peek, trình chiếu, Saved Views, khóa canvas và hai đường thoát overlay qua bộ thử native. Chưa xác nhận thao tác bàn phím hoặc khay hệ thống thật. Lưu 100 ảnh mất 21,3 ms và board hỗn hợp 32,1 ms, pan/zoom p95 tối đa 16,9 ms. Có phiên đo video đang chạy.

- **Media.** Đưa bộ hẹn giờ, hàng đợi, theo dõi hiển thị, xử lý khung hình web, phát nhóm và thu hồi tài nguyên vào `media-lifecycle.js`. Giữ logic phát, giới hạn và thời gian chờ. 11 ca kiểm thử video trước và sau, gồm đóng bitmap trả muộn mà không vẽ sau khi bỏ thẻ. 62 ca JS qua. Chạy native `--cases 100 mixed 1080p 4k --lifetime-cycles 1` (`run-2v731exj`). Cả 20 clip qua hover, mute, pause, seek 80% và loop. Sau 1,5 giây đóng, các bộ đếm ứng dụng về 0 trừ một WebGL dùng chung ở board hỗn hợp. Nhóm 1080p khởi động 1.512 ms, rơi 0/1.208 khung, trùng lúc phiên đo dài cũng phát 16 video. Nhóm 4K khởi động 151 ms, rơi 1/310. Cần đối chứng khi chạy riêng.

- **Chọn và biến đổi.** Năm kiểm thử trước và sau khi tách `selection-transforms.js` xác minh thứ tự layer, phân bố nhóm có khóa, kéo cạnh note, scale nhiều thẻ và resize Section mà không dàn lại thẻ. Bộ kiểm thử video dùng trực tiếp hàm chọn mới. Chạy `--cases 100 mixed` (`run-j4gc4_fl`) đạt các ca quét chọn, nhóm, layout, Section, 5 tab và SHA-256 đủ 228 thẻ. Pan/zoom p95 tối đa 17,5 ms. Save lần lượt 20,9 ms và 34,5 ms. Có phiên đo video đang chạy.

- **Vẽ.** Tách `drawing.js` sau khi kiểm tra nét ở zoom 12,5%, 100% và 400%, nhận diện hình cũ, hình bo góc chỉ có fill, bỏ qua thẻ ẩn khi tẩy. Tổng cộng 70 ca JS qua. Chạy native `--cases 100 mixed` (`run-7bfv4et3`) vẽ hình chữ nhật bo góc, đối chiếu RGBA 139/92/246/255 tại tâm, quét tẩy qua Path2D và Undo hai lần. Snapshot sau cùng khớp trước khi vẽ. Xác minh 228 thẻ, thời gian lưu 23,2 và 30,6 ms. Bài thử gọi hàm xử lý trực tiếp trong WebView2.

### Cửa sổ và điều khiển

- `python -B scripts/bench/windows_interactions.py`, `interaction-qysoq0x5`, Windows WebView2 158, DPI 100%. Chụp lại bằng PrintWindow sau khi phát hiện BitBlt chỉ lấy nền. Xem tám ảnh thật gồm Home, một ảnh được chọn, Find và Keyboard shortcuts ở 520 × 440 và 1366 × 768. Không thấy nút bị cắt hoặc đè nhau. Ở 520 px, Crop và Adjust thu về icon, Actions vẫn có nhãn, danh sách phím tắt cuộn riêng. Chưa thử màn hình DPI khác. Không đổi giao diện.
- Lặp hai lần ghim thật và mở cả Open board lẫn Save board. Kiểm tra HWND thuộc đúng tiến trình, Frame là cửa sổ cha bị vô hiệu hóa, dialog nằm trước cửa sổ cha theo thứ tự Z. Đóng bằng WM_CLOSE và kiểm tra pin vẫn bật. Trong bản thử, kể cả lỡ chọn file cũng không đọc hoặc ghi đường dẫn trả về.
- Phím tắt Pen tùy chỉnh Ctrl+Alt+K hoạt động trên canvas, không kích hoạt khi gõ note hoặc tương tác website. Dùng CompositionEvent và KeyboardEvent để thử chuỗi “Phối cảnh ánh sáng – đường phố”, Enter lúc đang ghép chữ và Ctrl+Enter khi nhập xong. Website dùng bộ điều khiển thật với phiên mạng giả, kiểm tra Escape trả focus. Chưa thay cho bộ gõ Windows thật, website ngoài, phím nóng toàn hệ thống và bấm khay thật.
- `run-cc5r062_` chạy `--cases 100 mixed --overlay` trên Windows. Khi chọn Section rồi nhấn Shift+P, mỗi Section chiếm một slide, kể cả khi đã thu gọn. Trước khi sửa, kiểm thử bắt được thẻ ngoài vùng chọn khi toàn bộ thành viên bị ẩn. Đã xác minh cả hai trạng thái trên WebView2, đúng tâm và số slide, Escape giữ lựa chọn và revision, mở rộng trả đúng camera trước khi thu gọn. SHA-256 khớp 228 thẻ. Kiểm thử JS còn xác minh hai Section kèm thẻ lẻ. Bấm Shift+P sau khi chỉ chọn từng thẻ vẫn trình chiếu từng thẻ.

## R4 · Bản chia sẻ

### Chuyển Windows → Ubuntu → Windows

[GitHub Actions 49088933591](https://github.com/youngmin2k/Frame/actions/runs/49088933591) chạy thành công tại `aee00d9`. Ba máy ảo riêng, chỉ chuyển file .frame tổng hợp. Không chia sẻ profile, thư mục nguồn hay cache media. Máy Windows nhận dùng WebView2 với proxy ngoài ứng dụng trỏ đến cổng cục bộ không phục vụ. Không ngắt mạng toàn hệ điều hành. Máy gửi chạy máy chủ thử ở loopback riêng nên máy nhận không truy cập được nguồn đó.

Lặp lại sau bản sửa luồng lưu tại `e062a41`. Ubuntu qua các bước mở, sửa, undo, redo, lưu và mở bản sao. Hai file chuyển đến máy Windows có đủ 8 thẻ và 7 tài sản. SHA-256 bản Windows gửi là `7db6e4be68fc6681a0d2333f1afa73968b3915319d24f114253a081a81c0469f`, SHA-256 bản Ubuntu lưu là `28309a8722d21451f98e19029563f414f8ee3c82211e69d9d58e069bd89d2a80`. SHA-256 của media và thứ tự nguồn từng thẻ giữ nguyên qua lần sửa. [GitHub Actions 49347337223](https://github.com/youngmin2k/Frame/actions/runs/49347337223)

Chạy lại tại `0995b36` sau bản sửa revision cho Dropbox. Máy Windows thứ hai mở đủ 6 thẻ từ gói gốc và 8 thẻ từ gói Ubuntu đã sửa, với 7 tài nguyên trong mỗi gói. Gói gốc khớp SHA-256 `dd909b4855411ae134d18cb93a8963d8cd57441e5399279c2d2b9662c9818294`. Gói từ Ubuntu khớp `095393b736943747c5c51eb2c07c15dc09c7ff9cc338f37b6517a31ebae178f8`. Phép thử so sánh SHA-256 từng tài nguyên và thứ tự thẻ sau khi chỉnh sửa. [Kết quả chuyển file tại 0995b36](https://github.com/youngmin2k/Frame/actions/runs/49365342884)

Tại `ab4c299`, lặp bài chuyển file với macOS 15.8.3 ARM64 ở giữa hai máy Windows. WKWebView mở, sửa, Undo/Redo, lưu và mở lại bản sao. Windows thứ hai xác nhận 6 thẻ trên board gốc, 8 thẻ trên bản macOS, cả hai đều có đủ 7 tài nguyên. SHA-256 media, crop, thứ tự thẻ, nhóm note Unicode và Section thu gọn khớp. Lượt Windows kiểm tra cả video, PDF và texture 3D. [Kết quả macOS](https://github.com/youngmin2k/Frame/actions/runs/49398915187) · [Phạm vi kiểm chứng](platform-study.md)

Ở `d7333ef`, kiểm tra lại đúng gói trên macOS sau khi sửa đường dẫn file phụ của model. H.264 qua phát, pause, tua và loop. OBJ có texture màu cam và đổi phối cảnh khi zoom. PDF vẫn được giữ làm tệp đính kèm. Bản thử Windows mở gói tổng hợp trong profile riêng và vẽ đúng texture, SHA-256 của bản thử là `412d2ec1abe2003e2060b2959a6ddfef845b092e8ffe8a6aa7e9d270f58aa97c`. Qua 77 kiểm thử JavaScript. [Kết quả kiểm tra media trên macOS](https://github.com/youngmin2k/Frame/actions/runs/49403797371)

Ubuntu offline qua kiểm tra media tại `4c850be` sau khi thêm nguồn HTTP loopback có chữ ký và cấu hình thiết bị âm thanh, video cho Xvfb. H.264 1080p phát, pause, tua, loop và dừng khi bỏ chọn. Phản hồi byte range đúng, chữ ký sai bị từ chối. Texture OBJ hiển thị và đổi hình khi zoom, PDF giữ dạng tệp đính kèm. Bản đã chỉnh mở lại với 8 thẻ và đúng SHA-256 của 7 tài nguyên. Qua 139 kiểm thử Rust mặc định, 77 JavaScript và 16 Python trên Windows. Đã mở bản xem thử trong profile riêng và đóng preview cũ qua lệnh đóng cửa sổ. [Kết quả kiểm tra media trên Ubuntu](https://github.com/youngmin2k/Frame/actions/runs/49408440906)

| Gói | Số thẻ Windows đọc được | Tài nguyên giữ nguyên | SHA-256 khớp trước và sau truyền |
|---|---:|---:|---|
| Windows gửi | 6 | 7 | `53e2f656a7c84359f4a0905249ae391b163e275f1a02dc4f3a288e29edc38c71` |
| Ubuntu chỉnh và lưu bản sao | 8 | 7 | `096ac93cffad16caff4767d5e688df146e6dd3998f9131145728929b74962961` |

Đã kiểm tra di chuyển ảnh, Undo, Redo, lưu và mở lại trên Linux với Xvfb. Crop, nhóm và Section được đưa vào dữ liệu khi lưu bằng kịch bản, không thao tác chuột. Máy Windows thứ hai kiểm tra cả hai gói gồm lật PDF, phát video, loop, note, OBJ, vật liệu, ảnh trùng, nguồn liên kết và các thay đổi sau chỉnh sửa. Xem [giới hạn phép thử](platform-study.md).

Ở `f1a33cf`, Ubuntu nhận gói Windows có SHA-256 `5029435b9592aa0a4c9cbda51d4f6fce4c7e0fc405ce26ffe6a3145b91811db3`, rồi biên dịch và chạy bài thử trong không gian mạng riêng chỉ có loopback và không có tuyến mặc định IPv4 hoặc IPv6. WebKitGTK mở và chỉnh board, thực hiện Undo và Redo, lưu và mở lại gói tám thẻ có SHA-256 `c5accd4e5ce8689f0b94dc532dafeecd0336eac8690316c63f8b6b8580aba9a8`. SHA-256 board gốc, SHA-256 từng tài nguyên và thứ tự nguồn thẻ đều khớp khi đối chiếu. Runner Windows riêng mở cả bản gốc sáu thẻ và bản Ubuntu đã sửa tám thẻ trong profile sạch. Cả hai gói nhận có đúng SHA-256 và đủ bảy tài nguyên. [Kết quả Windows → Ubuntu offline → Windows](https://github.com/youngmin2k/Frame/actions/runs/49383170132)

### Các lượt đối chứng trên một máy

- Bốn tiến trình độc lập trên một máy Windows, WebView2 158, chạy các vai trò `send`, `recipient`, `edit`, `return` trong `scripts/bench/exchange.py`. Gói 13.015.269 byte mở đủ 6 thẻ, lưu bản sao 13.015.914 byte và mở lại đủ 8 thẻ. Ảnh di chuyển từ x = 20 đến 62, Undo và Redo đúng, giữ crop 75%, hai note tiếng Việt chung nhóm và màu nền trong Section thu gọn. So SHA-256 cho bảy tài nguyên và từng đường dẫn theo thứ tự thẻ. Đã đối chiếu PDF, loop, note video, OBJ, MTL, texture, tên ảnh trùng và URL gốc. Đây là đối chứng cục bộ cho quy trình chuyển máy.

- Chạy `python -B scripts/bench/share_offline.py --large` trên Windows, thư mục thử `offline-wgjt04vi`. Hai tiến trình Tauri dùng profile riêng. Tải JPEG qua máy chủ HTTP kiểm thử, đóng máy chủ, chuyển profile, cache WebView2 và dữ liệu tạm cũ ra khỏi vị trí gốc. Thay đường mở nguồn bằng bản chia sẻ và buộc HTTP bên ngoài ứng dụng của WebView2 đi qua proxy cục bộ không phục vụ. Không thay cấu hình mạng Windows. Chưa thử gửi sang máy vật lý khác hoặc rút mạng của cả hệ điều hành.
- Bản nhận có đủ 6 thẻ. Mở ảnh tải về được, giữ URL bài gốc, hai ảnh trùng dùng một file và có tên riêng. PDF lật được trang 2. Video phát, giữ ghi chú và khoảng lặp. OBJ orbit được, ghi nhận yêu cầu tải MTL và PNG, kiểm tra byte cả hai trong gói. Không nhúng texture ngoài web, không tự tìm phụ đề SRT/VTT cạnh video. GLTF/GLB/FBX có đường xử lý tài nguyên riêng, chưa kiểm tra lại tất cả bằng bản nhận này. Dữ liệu nguồn trước khi gộp 13.052.335 byte, sau gộp 13.012.337 byte, file có manifest 13.015.269 byte.
- Ba lượt lưu bản chia sẻ 640 thẻ mất 1.213 / 2.874 / 3.100 ms, private đỉnh theo nhóm tiến trình 436,9 / 453,5 / 414,3 MiB. Thư mục media đang mở 1.071.999.874 byte. Tệp đóng gói tạm tối đa quan sát được 878.346.606 byte, lấy mẫu mỗi 100 ms. Lịch sử của bản sao mới 0 byte. Từ 1.071.999.823 byte nguồn còn 878.112.448 byte media trong 625 file, giảm 193.887.375 byte nhờ gộp 15 bản trùng của video. Kiểm tra từng tên, SHA-256 và ZIP Stored, không chuyển mã. Bản nguồn không đổi. Phép đo có phiên kiểm tra video khác đang chạy.
- Kiểm thử HTTP cục bộ có chuyển hướng tương đối đến ảnh gốc, từ chối chuyển vào mạng riêng, 401, 410, ngắt khi chưa đủ dữ liệu và thử lại. Kiểm tra không gửi cookie, phân biệt nội dung giả và phản hồi chỉ có một phần. Hủy đánh thức cả tác vụ đang đợi mạng. Hai lượt tải mô phỏng đang treo được hủy cùng lúc, không để lại tệp dở. Kiểm thử JS kiểm tra riêng trạng thái nhúng, preview, online và URL từng thẻ. Đường dẫn có kiểm soát của bản thử thay hộp thoại chọn đích. Đây không phải phép đo độ tin cậy của nhà cung cấp web thật.

## R3 · Ảnh đầu tiên khi mở board

### Máy ảo Windows 4 vCPU

Đo tại `563824e` trên Windows Server 2025, Hyper-V Video, AMD EPYC 7763 với 4 vCPU, RAM 16 GiB và WebView2 158. Mỗi bộ 1.000, 5.000 và 10.000 JPEG chạy ba lượt với profile mới, sau đó mở lại cùng file trong từng lượt. Cache của Windows không được xóa. Các cột thời gian ghi bằng ms. [Workflow và log số đo](https://github.com/youngmin2k/Frame/actions/runs/49405357658)

| JPEG | Lớp xem trước, trung vị / chậm nhất | Ảnh đầu trong scene, trung vị / chậm nhất | Mở lại, trung vị / chậm nhất | Fit All đủ pixel, trung vị / chậm nhất | Pan / zoom p95 xấu nhất |
|---|---|---|---|---|---|
| 1.000 | Không dùng | 384 / 388 | 277 / 307 | Không đo đủ pixel | 16,5 / 18,2 |
| 5.000 | 142 / 143 | 1.603 / 1.742 | 1.092 / 1.159 | 5.395 / 5.429 | 16,7 / 19,3 |
| 10.000 | 170 / 171 | 3.259 / 3.358 | 2.024 / 2.043 | 11.362 / 12.319 | 16,9 / 22,5 |

- Ở 10.000 JPEG, cả ba lượt thử Save sớm đều có 0 lệnh ghi và sau đó đủ 10.000 thẻ. Qua lưu và đối chiếu SHA-256 của 48.000 ảnh trong 9 lượt. Đỉnh private bytes của cây tiến trình cho ba cỡ lần lượt 205,9, 343,0 và 463,2 MiB.
- Mốc Fit All đủ pixel trên VM chậm hơn mục tiêu 2 giây. Cột pan và zoom đo trong vùng nhìn ban đầu. Các lượt pan khi lớp tổng quan đang dựng ghi riêng trong log `overview`. Hyper-V Video chưa kiểm chứng được GPU tích hợp vật lý.

### Điều phối Fit All khi ít luồng CPU

Lặp bộ 10.000 JPEG trên i7-14700KF, mỗi cấu hình ba lượt với profile mới và mở lại cùng gói. Gắn tiến trình đo vào bốn bộ xử lý logic và đặt ngân sách hàng đợi của bản đo ở bốn luồng. Các lô được đo khi WebView hiện nhưng thiếu focus. Đây là phép đối chứng cục bộ trên cùng máy với cùng fixture và không xóa cache hệ điều hành.

| Cấu hình | Số lô đồng thời | Fit All đủ pixel, trung vị / chậm nhất | Thời gian xử lý native cộng theo lô, trung vị | Pan / zoom p95 xấu nhất ở Fit All |
|---|---:|---:|---:|---:|
| Trước thay đổi | 1 | 5.590 / 5.692 ms | 4.412 ms | 17,0 / 16,9 ms |
| Nới hàng đợi JPEG nhỏ | 2 | 2.823 / 3.026 ms | 4.389 ms | 16,9 / 16,9 ms |
| Thêm thu nhỏ RGB theo hàng liên tục | 2 | 2.638 / 2.639 ms | 3.897 ms | 17,0 / 16,8 ms |

- Giảm 52,8% trung vị Fit All. Mốc ảnh nguyên bản đầu tiên trong scene đầy đủ ở cả ba cấu hình vẫn khoảng 2,8 giây. Cả 9 lượt kiểm tra 10.000 SHA-256, từ chối Save/Save As khi đang mở một phần, kiểm tra hit target sau pan/zoom và trả đúng kích thước JPEG nguồn khi chọn để zoom vào.
- Đường RGB giữ cùng giá trị RGBA của tile 32 × 32 so với bộ lọc cũ. Đối chiếu ảnh cạnh lẻ, ảnh đúng kích thước tile và ảnh có chiều rộng lớn. Giữ kiểm tra ICC, giới hạn ảnh và đường giải mã gốc. Bản thử với giải mã JPEG thu nhỏ ngay trong decoder cho sai số trung bình 18,25 trên thang RGB 255 ở nhóm ảnh mẫu 320 × 180, nên loại.
- Với bốn luồng CPU, canvas hiện nhưng thiếu focus chạy hai lô JPEG nhỏ. Canvas có focus được chạy tối đa ba. Khi đang kéo hay zoom, ngưỡng khởi động lại là một lô. Kiểm thử JS cũng kiểm tra canvas ẩn, ưu tiên tác vụ và tác vụ thường không dùng hạn mức JPEG.
- Ở `0904b2f`, `--cases mixed 5000 --quality` xác minh SHA-256 của 5.128 tài nguyên và đối chiếu pixel PNG gốc, crop, blend, exposure, palette, ICC sRGB và snapshot video. `--cases 10000 --lifetime-cycles 3` hủy đủ 8 lô JPEG mỗi lần đóng board. Số tác vụ đang chạy và bitmap trở về 0 sau cả ba lần. Đã kiểm tra trực tiếp cửa sổ Frame với board tổng hợp 10.000 ảnh trong profile riêng, giữ bản xem thử mở.
- Bỏ giới hạn affinity và chạy ba lượt trên chính máy 28 luồng. Fit All đủ pixel lần lượt 989,5 / 956,1 / 988,2 ms với 8 lô native. Qua kiểm tra đủ 10.000 SHA-256 mỗi lượt và không có lệnh ghi sớm. Qua 140 kiểm thử Rust mặc định và 77 JavaScript.

### Đo lại trên runner Windows 4 vCPU

Tại `0904b2f`, runner dùng AMD EPYC 9V74, 4 vCPU, 16 GiB RAM, Hyper-V Video và WebView2 158. Chạy cùng quy trình ba lượt cho mỗi cỡ board. Các cột thời gian ghi theo trung vị / chậm nhất, đơn vị ms. [Workflow và log số đo](https://github.com/youngmin2k/Frame/actions/runs/49410981492)

| JPEG | Lớp xem trước | Ảnh đầu trong scene đầy đủ | Ảnh đầu khi mở lại | Fit All đủ pixel | Đỉnh private MiB |
|---|---|---|---|---|---:|
| 1.000 | Không dùng | 292 / 292 | 176 / 181 | Không đo đủ pixel | 208,1 |
| 5.000 | 116 / 121 | 1.369 / 1.560 | 770 / 786 | 3.777 / 3.781 | 371,2 |
| 10.000 | 141 / 142 | 2.305 / 2.320 | 1.403 / 1.408 | 4.485 / 4.541 | 588,1 |

- Ở 10.000 ảnh, Frame thiếu focus và chạy hai lô đồng thời trong cả ba lượt. Pan và zoom p95 ở Fit All tối đa 16,7 ms. Ba lần gọi Save sớm đều có 0 lệnh ghi, và đối chiếu SHA-256 của 48.000 ảnh ở cả 9 lượt đều khớp.
- Trung vị Fit All 10.000 ảnh trong hai đợt VM lần lượt là 11,36 và 4,49 giây. Đỉnh private bytes tương ứng 463,2 và 588,1 MiB. CPU của hai runner khác nhau. Phép đối chứng có giới hạn affinity ở trên dùng cùng CPU để đo tác động của thay đổi. Runner mới vẫn trên mốc 2 giây và dùng adapter hiển thị ảo.

### Sau điều chỉnh Fit All

- Chạy lại 3 lượt trên 10.000 JPEG (`open-gabqpdt6`). Máy báo 28 luồng. Cho phép tối đa 8 lô JPEG nhỏ đồng thời khi có từ 8.192 thẻ trong lớp tổng quan, từ 16 luồng và từng ảnh trong lô không quá 256 KiB. Giữ giới hạn khi cửa sổ ẩn hoặc đang kéo, zoom. Không tăng số lô cho các tác vụ khác. Mỗi lượt có 9.890 ảnh dùng đường giải mã native.
- Fit All đến khi đủ pixel mất 1.678,5 / 1.723,1 / 1.766,8 ms. Ảnh đầu xuất hiện sau 283,4–298,5 ms ở profile mới, 128,5–137,4 ms khi mở lại. Ảnh trên scene hoàn chỉnh mất 2.814–2.849 ms ở lần mở đầu, 2.392–2.557 ms khi mở lại. Pan và zoom p95 xấu nhất ở 10.000 ảnh lần lượt 18,0 và 32,2 ms. Bộ nhớ private đỉnh 827,6 MiB trong bài thử có thêm lần mở để kiểm tra Save sớm. Cả 3 lượt từ chối ghi sớm và đối chiếu SHA-256 đủ thẻ. Chưa đo trên GPU tích hợp.
- Chạy `--cases mixed 5000 --quality` (`run-cqfqstke`). Tại Fit All, bốn thẻ có crop, multiply, exposure và palette giữ lớp hiển thị riêng. Ảnh JPEG có ICC sRGB dùng giải mã của WebView2, mẫu palette đúng màu dự kiến với dung sai 2 mức mỗi kênh. Zoom vào ảnh thường, ảnh ICC và ảnh crop khôi phục nguồn 320 × 180. Kiểm tra kích thước PNG 320 × 180 hoặc 160 × 90 sau crop và so 9 pixel với nguồn giải mã độc lập. Snapshot MP4 khi dừng tại 50% giữ 1920 × 1080 và khớp pixel lấy mẫu. Board còn có PDF và OBJ. Kiểm tra metadata chỉnh sửa và SHA-256 của 5.128 thẻ. Không suy rộng phép thử sRGB cho mọi profile màn hình hay không gian màu.

### Đối chứng trước điều chỉnh Fit All

Windows x64, WebView2 158, vùng canvas 1120 × 694. Chạy `python -B scripts/bench/open_stages.py --cases 10000 5000 1000 --repeat 3` trên bản thử `open-va01_x8f`. Mỗi lượt dùng profile Frame và WebView2 mới, mở lại cùng file trong cùng tiến trình. Không xóa cache của Windows. Mỗi ô thời gian ghi trung vị / chậm nhất, đơn vị ms.

| JPEG | Ảnh đầu trên canvas trống | Ảnh khi mở lại | Ảnh trong scene hoàn chỉnh, lần đầu | Ảnh trong scene hoàn chỉnh, mở lại | Fit All đủ pixel | Pan p95 | Zoom p95 |
|---|---|---|---|---|---|---|---|
| 10.000 | 314 / 333 | 139 / 141 | 2.914 / 3.017 | 2.393 / 2.455 | 2.988 / 3.020 | 16,8 / 16,9 | 20 / 22,5 |
| 5.000 | 342 / 350 | 72 / 95 | 1.414 / 1.442 | 520 / 1.095 | 783 / 1.430 | 16,8 / 16,8 | 16,8 / 16,8 |
| 1.000 | 416 / 418 | 134 / 198 | 416 / 418 | 134 / 198 | Không dùng lớp chung | 16,8 / 16,8 | 16,8 / 16,9 |

- Đo bằng Element Timing cho ảnh JPEG gốc. Ở 5.000 và 10.000 ảnh, kiểm tra 25 JPEG trong vùng nhìn có đúng kích thước pixel nguồn 320 × 180, và lớp xem trước được thu hồi. Kiểm tra vị trí hiển thị trên một ảnh chụp cửa sổ thử. Tổng cộng kiểm tra SHA-256, vị trí và thứ tự khi lưu lại 48.000 thẻ. Fit All đo sau khi mở lại, kiểm tra pixel giữa từng ảnh. Mốc 10.000 ảnh chưa đạt mục tiêu Fit All 2 giây.
- Với 10.000 ảnh, trung vị đọc thư mục ZIP 37,3 ms, manifest và kiểm tra đường dẫn 21,1 ms, xem trước và giải nén 2.272 ms, tạo scene và cấp quyền 256,6 ms, chuyển đổi URL 3 ms, phần còn lại của cầu nối 67,9 ms, tạo thẻ 88,4 ms. Phần cầu nối là ước lượng gồm cả tuần tự hóa và điều phối. Đo độc lập từng giai đoạn. Thời gian xem trước trùng với giải nén.
- Chỉ thử ưu tiên ảnh gốc trên canvas trống khi gói có ít nhất 1.024 tài nguyên, vùng nhìn chứa tối đa 40 JPEG chưa chỉnh, tổng tối đa 3 MiB và 12 triệu pixel. Đọc từ cùng tay cầm ZIP, kiểm tra đường dẫn, CRC và kích thước trước khi gửi. Giữ quy trình mở bình thường nếu có crop, blend, chỉnh ảnh, palette, Section, media khác trong vùng nhìn, lỗi giải mã hoặc vượt ngân sách. Không dùng đường dẫn tạm hay tạo thẻ để vẽ phần xem trước. Thời gian sẵn sàng chỉnh sửa còn phụ thuộc việc xác minh toàn bộ file.
- Kiểm tra bổ sung `open-uzxhg3be` dùng lệnh mở thực tế rồi gọi Save và Save As khi chỉ có lớp xem trước. Số lệnh ghi gửi xuống backend bằng 0, sau mở có đủ 10.000 thẻ và lease. So lại SHA-256 bản lưu đủ 10.000 ảnh. Fit All ở lượt bổ sung này mất 3.035 ms. Toàn bộ 49 test JS và 118 test Rust đạt, gồm đường mở lỗi và kết quả giải mã đến muộn.
- Đã loại thử nghiệm gom thư mục tạm. Một lượt đối chứng mất 2.984 ms tới ảnh đầu với cách cũ và 3.031 ms khi gom. Thử 8, 12 và 16 luồng ghi riêng trên cùng 10.000 JPEG lần lượt mất 2,23 / 2,26 / 2,23 giây. Giữ nguyên luồng ghi và cấu trúc gói.

## R2 · Đo bộ nhớ và hủy tác vụ

### Đối chứng 60 phút và bản tách media

- `3dff2c0`, Windows WebView2 158, `run-w4mw6vjz`, `--cases 1080p --soak-minutes 60 --timeout 300`. Đủ 62 chu kỳ phát 16 clip, bỏ chọn, cuộn khỏi màn hình, nạp lại, đóng và nghỉ. Có cả sự kiện soak và done. Khởi động nhóm trung vị 699 ms, p95 1.514,8 ms, chậm nhất 1.531,1 ms. Rơi 58/74.750 khung (0,0776%). Bài 8 giờ trước đó có trung vị 755,2 ms, p95 1.522,2 ms và chậm nhất 1.542,1 ms. Thời gian chạy và hoạt động đồng thời khác nhau.
- 94 mẫu private bytes sau khi đóng 30–45 giây, trung vị 815,35 MiB. Theo từng khoảng 10 phút là 791,4 / 814,35 / 813,45 / 823,9 / 826,8 / 815,05 MiB. Đầu đến cuối tăng 23,65 MiB. Tiến trình GPU WebView2 từ 404,94 lên 425,70 MiB, renderer 307,21 lên 310,88 MiB, native 10,21 lên 14,19 MiB. Đây là trung vị riêng từng chuỗi, không cộng các trung vị. Đỉnh cả cây lấy mẫu dày hơn là 1.197,4 MiB. Số liệu GPU ở đây không phải VRAM. Phần tăng không đều và giảm trong khoảng cuối. Không đủ để quy toàn bộ cho cache, hay giải thích hết 50,2 MiB trong bài cũ.
- Có tải khác trong một số khoảng. Thử Rust sau chu kỳ 5 và 50, thử offline sau 10 và 13, build và QA R4–R5 sau 16, 24–25, 28, 30, 33, 35, 37, 39, 41–42. Có hai nhóm video cùng chạy ở chu kỳ 29. Không loại các mẫu đó.
- Bài `run-5q2vvigh` trước tách cho thấy sau lần đóng thứ ba (khoảng 1,5 giây), private bytes gần nhất ở board 100 ảnh là 272,1 MiB, 5.000 ảnh 459,6 MiB, 1080p 997,0 MiB và 4K 1.068,6 MiB. Ban đầu các cửa sổ trống khoảng 209–224 MiB. Bộ đếm đang phát, nguồn còn gắn sau khi tháo, media có dữ liệu giải mã, bitmap, URL và hàng đợi của ứng dụng đã về 0. Một WebGL chung được giữ ở board hỗn hợp. Bộ đếm không bao quát decoder phần cứng hoặc cache nội bộ của WebView2.
- Sau khi tách, chạy riêng `run-ylxsw0hb`, `--cases 1080p 4k --lifetime-cycles 3`. 16 clip Full HD khởi động 675 / 648,5 / 1.519,3 ms, rơi 2/3.626 khung, đỉnh 1.183,4 MiB. 4 clip 4K mất 123,4 / 123,6 / 125,8 ms, rơi 2/927 khung, đỉnh 1.177,5 MiB. Cả 60 lượt kiểm tra hover, mute, pause, seek 80% và loop đều đạt. Bộ đếm sau cả sáu lần đóng về 0. Vẫn có lượt chậm trên 1,5 giây ngay cả khi chạy riêng. Cần ghi tín hiệu làm hàng đợi chậm lại trước khi chỉnh thuật toán.


### Kết quả đến muộn

- Chạy Windows Tauri với WebView2 158, viewport 1120 × 694. Trong bản thử, giữ kết quả PDF và OBJ đã đọc, giả lập phản hồi thumbnail, phát video thật rồi thay thẻ giữ nguyên ID hoặc chuyển sang tab mới. Sau khi trả kết quả, scene không đổi, model cũ được giải phóng đúng một lần, PDF không xuất hiện trong cache của tab mới và nguồn video cũ đã ngắt.
- Thử lần đầu khi cửa sổ ở nền bị timeout vì bài thử vừa giữ chỗ tải PDF vừa đợi OCR. Bộ điều phối chỉ chạy OCR ở nền khi các chỗ khác trống. Đã tách bài thử OCR sang board ảnh riêng. Sau khi thay ảnh và hủy tìm kiếm, tác vụ nhận diện đầu tiên trả về muộn không ghi chỉ mục và không đọc tiếp ảnh thứ hai.
- Trên 5.000 JPEG, đóng Fit All ba lần khi mỗi lần có 4 lô đang xử lý và 2 lô chờ. Cả 12 lô nhận tín hiệu hủy từ giao diện. Bài Rust ngắt sau ảnh đầu trong lô 32 ảnh, bỏ toàn bộ kết quả dở. Bài JS trả dữ liệu trễ sau khi hủy. Tách riêng ba bằng chứng này vì không đo trực tiếp được số ảnh Rust đã giải mã trước khi nhận tín hiệu trong từng lần mở thật.

- 47 test JS, 117 test Rust và bản build Windows đạt. Phiên thử `run-5q2vvigh` chạy 3 chu kỳ mỗi loại trên 100 JPEG, 5.000 JPEG, board hỗn hợp, 16 video 1080p và 4 video 4K. Sau 15 lần đóng, tất cả bộ đếm tài nguyên theo dõi trở lại mức trống trong mẫu sau 1,5 giây, ngoại trừ một WebGL dùng chung ở board hỗn hợp. Chạy thêm lượt Library và đối chiếu SHA-256 sau lưu 100 ảnh trên cùng bản thử.
- Cả 60 lần thử từng video đều đạt hover, mute, tạm dừng, seek đến 80% và quay về mốc 5% sau khi đi qua 85%. Đo lúc phát nhóm trước khi thử hover. Full HD rơi 1/3.605 khung, khởi động nhóm 786,1 / 1.537,3 / 1.528,8 ms, private đỉnh 1.161,3 MiB. 4K rơi 12/933 khung, trong đó 9 ở lượt cuối, khởi động 124 / 128,4 / 126,5 ms, private đỉnh 1.179,2 MiB. Thời gian khởi động nhóm tăng ở lần mở lại Full HD cần đối chứng với trạng thái focus. Mẫu ngắn có gắn bộ đếm và thêm thao tác. Chưa kết luận về tốc độ dài hạn hay nguyên nhân tăng bộ nhớ.

### Mốc đối chứng trước đó

- Sau khi bổ sung hủy Library, chạy 46 test JS, 116 test Rust và 3 test Python. Bản Tauri kiểm tra cả hủy quét, hủy phân tích và thử lại. Hai lượt `--cases 100 mixed` đối chiếu SHA-256 trên 228 thẻ.
- Chạy lại báo cáo trên log 8 giờ, xác nhận 492 chu kỳ, 443/592.875 khung rơi, trung vị bộ nhớ nghỉ 811,8 → 862,0 MiB, chênh 50,2 MiB. Dữ liệu cũ dùng hai đồng hồ tương đối nên ranh giới 30–45 giây là gần đúng. Bản benchmark mới ghép thời điểm của cả hai nguồn và tách bộ nhớ theo tiến trình.
- Trên mã ứng dụng `ed0bb24`, chạy `--cases 100 mixed 1080p 4k --lifetime-cycles 3`. So 12 lần đóng board với canvas trống. Sau 1,5 giây, bộ đếm nguồn media đã tách, player đang phát, bitmap còn mở, URL tạm, ảnh tĩnh video và hàng đợi theo dõi đều về 0. Board hỗn hợp giữ một context WebGL dùng chung. Chưa đo được số decoder phần cứng thực. Không cưỡng bức dọn bộ nhớ.
- Cũng trên bản đó, chạy riêng 16 video 1080p trong 5,02 phút, 6 chu kỳ. Khởi động nhóm trung vị 732,4 ms, rơi 7/7.233 khung hình. Với 8 mẫu ở 30–45 giây sau đóng board, bộ nhớ private trung vị 763,65 MiB. Theo từng nhóm, tiến trình Rust 9,11 MiB, renderer 305,59 MiB, tiến trình GPU của WebView2 388,97 MiB. Đây là bộ nhớ private của tiến trình, tách riêng khỏi VRAM. Lượt ngắn giúp định vị nơi giữ bộ nhớ. Chưa xác định được nguyên nhân tăng sau 8 giờ.
- Library đang quét có thể hủy giữa các tệp và thư mục. Tra cứu nội dung kiểm tra yêu cầu hủy sau mỗi 64 KiB khi đọc và giữa các bước giải mã. Kết quả đến muộn sau khi đóng hoặc đổi bộ lọc bị loại bỏ. Thử hủy giữa quét trước khi ghi chỉ mục, mở lại và đọc lại toàn bộ hash. Tác vụ giải mã đơn lẻ có thể phải chạy hết.

## R1 · Lưu và phục hồi trên Windows, 13/12/2026

- `scripts/bench/windows_pair.py` chạy đồng thời hai cửa sổ Tauri với chung thư mục profile, thư mục tạm và board. Trong lúc dọn cache, cả hai đọc được dữ liệu, xuất ảnh có pixel ở tâm và lưu được hai chỉnh sửa riêng. Chỉ một lượt ghi vào đích chung. SHA-256 của file gốc không đổi. Sau khi đóng board vẫn đọc được đường dẫn media đã copy. Bài thử giữ đường xử lý copy và tuần tự hóa của Frame, thay bước ghi clipboard Windows bằng file riêng cho từng cửa sổ.
- Tái hiện lỗi Recovery trả lại nội dung cũ khi thay clip bằng file khác cùng đường dẫn, kích thước và thời gian sửa. Sau khi dùng định danh file và kiểm tra lại nguồn sau khi chép, bản nháp khôi phục đúng nội dung mới ngay cả khi đã xóa nguồn thử. Chỉ cập nhật danh sách tài nguyên dùng lại sau khi ghi xong manifest.
- Rust chạy hai tiến trình độc lập với cùng profile và bản gốc tổng hợp. Cả đích mới và ghi đè đều có đúng một lượt thắng. Tiến trình còn lại giữ được thay đổi trong bản sao. Thử thoát giữa bước đóng gói và thay thế, khôi phục bản nháp sau khi mất nguồn, kiểm tra quyền sở hữu bản nháp, ghim và mở lại Versions. Khi Windows khóa file thứ hai trong lúc đóng gói, bản gốc và revision không đổi, file tạm được thu hồi và lần thử lại thành công. Hủy hoặc lỗi ở tab thứ hai của Save all được kiểm tra riêng bằng JS.
- Native Tauri chạy `--cases mixed 100`. Ở lượt thử đầu, một video ngoài vùng nhìn không đạt kiểm tra metadata. Bố trí lại mẫu thành hai hàng và kiểm tra riêng khả năng nhìn thấy, tải ảnh và phát video sau khi chọn. Năm tab hỗn hợp giữ thứ tự, góc nhìn, ghi chú, loop và Undo/Redo sau khi dọn cache. Đối chiếu SHA-256 của 128 và 100 thẻ ở hai board tương ứng.
- `scripts/bench/compatibility.py` dựng hai bản Tauri có gắn mã kiểm thử, dùng mã nguồn hiện tại và commit `da2b430` của v2.9.38. Chu trình mới → 2.9.38 → mới giữ SHA-256, tên file vật lý và nội dung scene trên mẫu 8 thẻ gồm JPEG, PDF, OBJ, MP4, text tiếng Việt, shape, ảnh đã chỉnh và thẻ dùng chung media. Kiểm tra cả Section thu gọn, nhóm, layout, link, góc nhìn, loop và note. Ngoại lệ đã xác nhận là v2.9.38 làm mất tên riêng `assetLabel` khi lưu lại. Kiểm tra thông báo trong Prepare for sharing và vị trí so với nút Save. Cảnh báo dựa vào tên riêng có sẵn hoặc các file khác tên cùng loại, đuôi và dung lượng. Chỉ khi lưu mới so SHA-256 để quyết định gộp.
- Đã chạy 115 test Rust và 44 test JS. Các thử nghiệm trên dùng file tổng hợp, không cài đè bản Windows, không làm đầy ổ, không rút ổ vật lý hay đồng bộ cloud giữa hai máy. Thử nghiệm ứng dụng cũ dùng cùng bộ phụ thuộc và môi trường Windows, không đại diện cho mọi bản phát hành trước đó.

## Kiểm tra tích hợp sau F30

Windows, 27 lần chạy cô lập bằng `--full --fit-all --repeat 3 --timeout 300`. Dưới đây là trung vị của ba lần ở mỗi bộ dữ liệu. Thời gian CPU là tổng thời gian lấy mẫu theo PID trong cả bài thử, gồm mọi tác vụ phụ. Dung lượng tạm là thư mục media đang mở sau khi nạp, chưa tính profile trình duyệt, bản sao lưu và lịch sử. Các mốc có tải đồng thời từ bài kiểm tra video kéo dài.

| Board | Ảnh hiện trong khung có kích thước (ms) | Lưu bản sao (ms) | CPU (giây) | Private đỉnh (MiB) | Media tạm (MiB) |
|---|---:|---:|---:|---:|---:|
| 100 JPEG và các bài chức năng | 81 | 28 | 5,45 | 600 | 3,8 |
| 500 JPEG | 201 | 96 | 3,12 | 376 | 19,1 |
| 1.000 JPEG | 315 | 183 | 3,47 | 389 | 38,1 |
| 5.000 JPEG | 1.337 | 511 | 9,55 | 528 | 190,7 |
| 10.000 JPEG | 2.708 | 1.022 | 17,27 | 646 | 381,5 |
| 640 thẻ, khoảng 1 GiB | 981 | 1.912 | 12,67 | 970 | 1.022,3 |
| 128 thẻ hỗn hợp | 132 | 59 | 3,12 | 551 | 17,1 |
| 16 video Full HD | — | — | 5,81 | 1.001 | 197,2 |
| 4 video 4K | — | — | 4,58 | 1.037 | 192,2 |

- Pan và zoom p95 trung vị 16,8–16,9 ms. Fit All đến lúc kiểm tra được pixel tâm các ảnh mất 769 ms với 5.000 ảnh và 1.689 ms với 10.000 ảnh. Lượt xấu nhất 10.000 ảnh là 1.978 ms. Có một lượt lưu 5.000 ảnh mất 1.914 ms, nguyên nhân chưa xác định. Nhóm Full HD trung vị 715 ms, 7/3.624 khung rơi. Nhóm 4K 132 ms, 4/928 khung rơi.
- Probe ghi thời điểm giải mã và thời điểm WebView2 báo đã vẽ qua Element Timing. Đánh dấu img từ trước lúc gán src chỉ trong bản benchmark. Thời gian tính từ yêu cầu mở board trong ứng dụng đã chạy. Thời gian này không bao gồm khởi động hệ điều hành. Đợt riêng 9 lượt có đủ dữ liệu cho mọi thẻ ảnh ban đầu. Trung vị giải mã và vẽ ảnh đầu tiên lần lượt là 53 và 150 ms với 100 ảnh, 291 và 367 ms với 1.000 ảnh, 2.719 và 2.747 ms với 10.000 ảnh. Lượt chậm nhất hiển thị ảnh đầu trong 2.818 ms. Bước backend mở 10.000 ảnh vẫn chiếm phần lớn độ trễ.

## F29–F30 · Nền tảng và giới hạn

- [Đối chiếu Windows, nền tảng thử nghiệm và Electron](platform-study.md). Kiểm tra bridge giả lập Win32, MacIntel và Linux x86_64. Chưa biên dịch trên Linux hoặc macOS. Chưa có số liệu để cam kết hỗ trợ hoặc thời gian đóng gói.
- Kiểm tra JS dưới, đúng và trên ngưỡng 500 Pin, 16.384 px, 64 MP, 32 MP và 3,2 MP. Kiểm tra số lượng Library 2.000 board và 50.000 thẻ bằng file tổng hợp. Kiểm tra phép so kích thước Rust 256, 384 và 512 MiB, không tải thật hàng trăm MiB tại mỗi ngưỡng. Kiểm tra HTTP cục bộ khi sai loại, phản hồi một phần, hủy hoặc tải trùng. Pinterest dùng dữ liệu giả lập.
- Probe Tauri kiểm tra yêu cầu xác nhận thu nhỏ khi xuất, pixel đầu ra giữ nguyên lề, gợi ý thu nhỏ cutout và không làm board dirty. Ảnh 3.400 × 1.200 nhận diện được chữ FRAME qua Windows OCR với một lần toàn ảnh và ba vùng nhỏ. Chưa đo độ chính xác chữ viết tay. Không thay đổi pipeline viền tách nền, chưa xác minh thực tế cutout 32 MP qua model tải ngoài. Đã xem ảnh UI ở 520 × 440 và 375 × 650, sửa checkbox bị kéo dài và dòng Preview trong Versions.
- Mốc bổ sung F01, F05 và F06. Probe 100 tạo .purgif JSON với dataURL và .frame JSON v1 gồm note, shape, nhóm, Section thu gọn, Auto Layout, góc nhìn, crop, blend và chỉnh sáng. So sánh các trường sau mở và sau lưu bản sao, đối chiếu byte file nguồn. Preview phiên bản lưu trước mở ở tab khóa, đóng vẫn giữ thay đổi trên board cũ. Đã kiểm tra ghi đè tệp chỉ đọc và tệp mở độc quyền trên NTFS trong thư mục tạm. Chưa ngắt ổ vật lý hay thử lưu đồng thời từ hai máy.
- Tất cả tùy chọn thu nhỏ mặc định tắt. Bỏ chọn hoặc hủy thao tác để giữ nguyên tệp. Các thay đổi không tự nâng phiên bản .frame. Muốn quay lại phần mềm trước, lưu bản sao trước khi đóng các tab rồi mở bản phát hành cũ với bản sao. Lịch sử và tùy chọn cá nhân chỉ có trên máy hiện tại.

## F23–F28 · Library và tìm ảnh

- Windows native, hai lượt với 2 board × 100 ảnh, Favorites theo nội dung, SHA-256, so sánh, Similar image, lưu bộ lọc và Find theo hướng. Test Rust khởi động lại, đổi tên, sao chép, ngắt thư mục giả lập, ngoài thư mục cho phép và tạo lại chỉ mục. Ảnh cũ trong tệp, thẻ đã đổi nguồn và ảnh offline có kết quả khác nhau. Chỉ mục metadata tối đa 64 MiB trên đĩa, có thể dựng lại. Phải quét tên file và so revision khi mở Library. Tại thời điểm đo cũ, các đặc trưng ảnh chỉ nằm trong RAM trong phiên. Xem kết quả mới ở R6.
- Hai lượt truy vấn hai từ trên metadata tổng hợp trong WebView2, mỗi lượt lấy trung vị 9 lần. 10.000 mục mất 7,7–7,8 ms dựng chỉ mục JS và 0,5 ms truy vấn. 50.000 mục mất 35,2–56 ms và 2,1–2,3 ms tương ứng. Hiện 7 hàng tính cả mở hộp thoại và hai nhịp vẽ mất 18,8–39,6 ms. Không tính quét ổ, OCR, giải mã hoặc hash vào thời gian tìm. Đã kiểm tra ảnh chụp renderer ở 800 × 675, 520 × 440 và 375 × 650. Bộ lọc thay thế danh sách ở cửa sổ nhỏ.
- Chạy `python scripts/bench/similarity.py` trên 132 hình học tổng hợp 12 nhãn có bản sao, đổi màu, crop và thay bố cục. Tỷ lệ đúng trong 10 kết quả đầu 31,97% với thuật toán hiện tại, 92,88% với vector trước lớp phân loại của [MobileNetV2-12](https://github.com/onnx/models/tree/main/validated/vision/classification/mobilenet) (Apache 2.0, 13.964.571 byte, SHA-256 cố định trong script). Khoảng 0,08 ms tạo đặc trưng JS từ mẫu đã thu nhỏ, 4,07 ms tiền xử lý và suy luận CPU hai luồng trên ONNX Runtime 1.23.2. Hai khoảng thời gian có phạm vi khác nhau.
- Kết quả tổng hợp chỉ dùng để sàng lọc. Chưa có bộ ảnh do artist gán nhãn hay số đo sử dụng RAM dài hạn của model nên model chỉ chạy trong QA, không đi vào app hoặc bộ cài. Đánh giá lại bằng `--manifest labels.json --model mobilenetv2-12.onnx` với Python 3.11, NumPy, Pillow, ONNX 1.19.1, ONNX Runtime 1.23.2 và Node. Manifest là mảng đối tượng `file` và `label` cục bộ.
- Chỉ mục cá nhân, Favorites và bộ lọc không ghi vào .frame. Thay đổi không cần chuyển đổi file cũ. Gỡ bộ lọc bằng Clear, chuyển về bản trước bằng cách mở lại board đã lưu. Thiếu thử nghiệm ổ rời vật lý và dữ liệu thật nhiều thư mục. Thay đổi tên tệp nguồn trên ổ ngoài có thể cần Refresh.

## F21–F22 · Phiên và tab

- Chạy probe native Windows với mixed và 100. Năm tab cùng có thay đổi, hủy đóng cửa sổ, kiểm tra camera, selection, tách Undo và Redo, đóng từng tab đã Undo, mở lại cùng đường dẫn. Xác nhận video nền bị tháo khỏi DOM, dừng và phát lại từ vị trí cũ. Đối chiếu SHA-256 sau khi lưu lại. Test riêng bản nháp chụp đúng nội dung khi chuyển tab.
- Khi đang lưu hoặc nhập, Frame chặn chuyển tab. Tab nền vẫn giữ dữ liệu lịch sử và quyền đọc media. Khi trở lại cần dựng lại DOM. Âm thanh rời giữ vị trí và chờ bấm phát. Trình phát web phụ thuộc nhà cung cấp. Đã mô phỏng hủy và lỗi ghi ở tab thứ hai trong Save all, sau đó thử lưu lại. Chưa thử crash nhiều cửa sổ. Danh sách đường dẫn phiên gần nhất do cửa sổ cập nhật cuối ghi lại.

## F16–F20 · Điều hướng và cửa sổ

- Chạy native 100 ảnh và mixed. Đã thử tìm có dấu, gọi 9 thao tác khi khóa và so sánh snapshot, trình chiếu 2 thẻ, Quick Peek, trả camera và selection, tạo, tới và Undo góc nhìn. Bảng lệnh lấy tên và phím từ Keyboard shortcuts và menu vùng chọn. Tên góc nhìn không được lưu vào lịch sử lệnh. Kiểm tra trực quan bằng renderer dùng dữ liệu giả ở 520 × 440 và 1366 × 768. Chưa xác nhận mọi đường tắt tùy biến, phím IME, đa màn hình hoặc playback của từng nhà cung cấp.
- Thử riêng `--cases 100 --overlay` trên Windows. Kiểm tra alpha 191 tại 75%, cờ xuyên chuột và đăng ký thật hai lần. Kiểm tra thoát bằng gửi thông điệp Windows cho phím tắt và biểu tượng tray trực tiếp đến cửa sổ thử. Chưa dùng bàn phím vật lý từ phần mềm đồ họa khác hoặc thử đa DPI. Opacity và click-through không lưu sau khởi động lại.

## F12–F15 · Hiệu năng canvas và video

### F15 · Kết quả 8 giờ

Chạy `--cases 1080p --soak-minutes 480` trên Windows, i7-14700KF, RTX 4070 SUPER, WebView2 158, bản `9f75f6c`. Bản `b732394` giữ nguyên mã phát video. Hoàn tất 492 chu kỳ, có đủ 492 kết quả video và sự kiện kết thúc. Mỗi lượt mở board, phát nhóm 16 video, kiểm tra tiến độ, đóng board rồi nghỉ khoảng 50 giây. Tổng thời gian bao gồm cả lúc nghỉ.

| Chỉ số | Trung vị | p95 | Đỉnh |
|---|---:|---:|---:|
| Khởi động nhóm (ms) | 755,2 | 1.522,2 | 1.542,1 |
| Bộ nhớ private cả cây tiến trình (MiB), lấy mẫu mỗi 10 giây | 852,6 | 1.053,8 | 1.186,9 |
| GPU toàn hệ thống (%) | 6 | 12 | 66 |
| VRAM toàn hệ thống (MiB) | 1.802 | 2.139 | 2.785 |

- Tổng cộng rơi 443/592.875 khung hình trong các đoạn đo (0,0747%). Tổng CPU lấy mẫu 2.093 giây. Đỉnh bộ nhớ từ bộ theo dõi tần suất cao hơn là 1.192 MiB.
- Trung vị bộ nhớ 10 phút đầu và cuối lần lượt là 793,9 và 864,2 MiB. Để so cùng giai đoạn nghỉ, lấy các mẫu sau mốc kết thúc từng chu kỳ khoảng 30–45 giây. Trung vị theo từng giờ là 811,8 / 813,2 / 813,9 / 842,0 / 850,5 / 857,4 / 848,4 / 862,0 MiB. Giờ cuối cao hơn giờ đầu 50,2 MiB. Bốn giờ cuối dao động trong khoảng 14 MiB. Cần tiếp tục theo dõi phần tăng bộ nhớ nghỉ, chưa đủ dữ liệu để kết luận nguyên nhân.
- Đầu bài có build, QA và nhiều cửa sổ preview chạy đồng thời. Đã đóng 8 preview cũ sau khoảng 3 giờ 34 phút. Số liệu toàn hệ thống chịu ảnh hưởng bởi các hoạt động đó. Chưa có lượt đối chứng GPU tích hợp hay chạy cùng một ứng dụng đồ họa với tải kiểm soát.

### Bài 60 phút và các phép đo ngắn

- F15 trên e1275ae, Windows, RTX 4070 SUPER. Chạy 60 phút qua 62 chu kỳ mở, phát nhóm 16 video 1080p, dừng, kiểm tra hàng đợi, dọn board và đợi khoảng 50 giây. Thời gian khởi động nhóm trung vị 736,6 ms, p95 1.520,1 ms, cao nhất 1.532,5 ms. Rơi 69/74.875 khung trong các đoạn lấy mẫu (0,0922%). Bộ nhớ private toàn cây tiến trình trung vị 817,2 MiB, đỉnh 1.170,9 MiB. GPU hệ thống trung vị 5%, VRAM hệ thống trung vị 1.760 MiB. Có chạy build và QA khác cùng lúc. Các con số GPU gồm mọi tiến trình. Dùng `scripts/bench/soak_report.py` để cộng tất cả chu kỳ. Chưa có máy GPU tích hợp hoặc môi trường ứng dụng đồ họa phù hợp để đối chứng.

Cùng máy, chạy `--cases 100 mixed 1000 5000 10000 1080p 4k --fit-all --repeat 3`. Mọi lượt kiểm tra xong cả số thẻ, SHA-256 của tài nguyên đã lưu hoặc tiến độ phát từng video.

| Tải | Mốc ban đầu | Trung vị mới | Kiểm tra bổ sung |
|---|---:|---:|---|
| 1.000 JPEG, p95 pan / zoom | 16,8 / 16,8 ms | 16,8 / 16,8 ms | 383 MiB private đỉnh |
| 5.000 JPEG, đủ kích thước nguồn | 2.688 ms | 765 ms | 783 ms đủ pixel giữa từng thẻ, 562 MiB |
| 10.000 JPEG, đủ kích thước nguồn | 6.010 ms | 1.650 ms | 1.684 ms đủ pixel giữa từng thẻ, 668 MiB |
| 16 video Full HD | 866 ms | 721 ms | 2/3.631 khung rơi. Lượt chậm nhất 1.472 ms |
| 4 video 4K | 131 ms | 127 ms | 6/929 khung rơi, tăng 2 khung so với mẫu trước |

- Mốc kích thước trước dùng naturalWidth, sau dùng kích thước ảnh gốc Rust đọc hoặc naturalWidth. Không so với thời gian giải mã toàn bộ ảnh gốc khi zoom gần. Probe còn đọc alpha tại tâm của từng ảnh trên layer, thử chọn để lấy lại đúng 320 × 180 và từ chối tệp ngoài phạm vi. Thử tăng song song lên 48 lượt giải mã vẫn mất 5.741 ms. Thử gom tệp thành blob mất 7.967 ms, đỉnh 1.358 MiB. Cả hai phương án đã loại.
- Đường nhanh dùng JPEG local tối đa 1 MiB, 4 triệu pixel và cạnh preview tối đa 32 px. Tối đa 32 ảnh mỗi lô, 6 lô đang xử lý. Ảnh ICC, thẻ có crop, blend, chỉnh màu, palette và thẻ qua ngưỡng dùng luồng cũ. Không thay URL gốc. Kết quả này chưa đại diện cho thư viện ảnh RAW hoặc các lớp xen kẽ.
- Video saver trong menu board giới hạn khởi động nhóm, bỏ preload player web nhàn rỗi và giãn nhịp preview web ngoài focus. Mặc định phản hồi theo trễ bộ hẹn giờ, số khung rơi và heap JS khi trình duyệt cung cấp. Đây là tín hiệu gần đúng, không đo áp lực VRAM. Hàng đợi nền chia sẻ slot giữa thumbnail, trang tài liệu, 3D và OCR. Công việc native đang chạy không bị cưỡng bức dừng khi đổi board.
- Đo dài hạn dùng `--cases 1080p --soak-minutes 60`. Các số systemGpuPercent và systemVramMiB là của toàn GPU, có thể bao gồm ứng dụng khác. Bài dài hạn được theo dõi riêng, không tính vào các số ngắn trên.

## F08–F11 · Chia sẻ và PureRef

- Đã thử 100 ảnh qua Tauri, mở và đóng Prepare for sharing, so sánh dữ liệu trước và sau, từ chối URL .test ở cả bước kiểm tra và tải. Rust dùng máy chủ thử nội bộ tách khỏi client sản phẩm để kiểm tra truyền byte, phản hồi 206, MIME sai, trùng nội dung và hủy. Giao diện dùng cầu nối mô phỏng tại 800 × 650 và 520 × 440, gồm lỗi tải và thay link. Hai lượt truyền đồng thời. Pause chờ lượt hiện tại, đóng sẽ hủy hàng đợi và thu hồi nguồn tạm. Đường dẫn tệp giống nhau dùng chung tài nguyên. Các lượt tải cùng loại có SHA-256 giống nhau dùng chung tệp tạm. Bản bổ sung gộp ảnh, video và audio local khác đường dẫn khi cùng loại, phần mở rộng, số byte và SHA-256. Chỉ chạy trong Prepare for sharing. Kiểm tra revision sau đóng gói. Mẫu Rust ba file cùng kích thước giữ hai payload khác nhau, ba thẻ, tên gốc, tag và vị trí. Tên riêng của bản trùng lưu ở trường tùy chọn assetLabel, ứng dụng cũ bỏ qua trường này có thể hiện tên file chung. Dự toán trước khi xuất có thể cao hơn kích thước sau gộp. File 3D, tài liệu và ảnh inline không đi qua bước gộp theo hash.
- Lượt native trên board 1.072.236.351 byte gồm 624 JPEG, 16 MP4. Lưu mới 5.213,5 ms, ghi đè có lịch sử lần đầu 4.063,9 ms, lần hai 1.410,6 ms. Lịch sử tăng từ 1.076.154.980 lên 1.076.273.810 byte. Tệp tạm cần chỗ cho cả board mới và vùng lịch sử có thể cần thêm chỗ cho bản cũ. So khớp SHA-256 cả 640 thẻ. Đây là một lượt, chưa kết luận tốc độ trung bình. Mẫu FBX thiếu texture đã thử xóa thư mục gốc trước khi mở lại. Chưa thử chia sẻ qua máy vật lý thứ hai mất mạng, phụ đề rời hay mọi nhà cung cấp link.
- [PureRef-format](https://github.com/FyorDev/PureRef-format) có giấy phép MIT, mô tả 1.10/1.11. Mẫu Qt tự tạo kiểm tra PNG dùng chung, nguồn liên kết, note bị bỏ qua, thứ tự lớp, lật, xoay, crop, file bị cắt và bảo toàn byte nguồn. Không kiểm chứng nhóm lồng nhau. [Khảo sát 2.1](https://github.com/Vacyyyy/pur-2-file-format) mô tả định dạng dùng SQLite và các trường Qt, ghi rõ 2.0, ảnh liên kết và một số kiểu sắp thứ tự chưa được xác minh. Chưa thấy giấy phép tại thời điểm kiểm tra. Không đưa mã hoặc fixture đó vào Frame. Chỉ cân nhắc hỗ trợ sau khi có mẫu được phép dùng và bộ đối chiếu với PureRef thật.

## Mốc đối chiếu e8ba216

Ngày 12/12/2026, chạy `python -B scripts/bench/run.py --full --fit-all --repeat 3 --timeout 300` sau khi build UI. Dữ liệu tổng hợp trong hồ sơ riêng, canvas 1120 × 694, WebView2 158, i7-14700KF, RTX 4070 SUPER. Mỗi ô là trung vị của ba lượt. Đơn vị ms, riêng bộ nhớ là đỉnh private bytes tính theo MiB của cả cây tiến trình. Pan và zoom dùng trung vị các p95 từng lượt. Mở đo đến callback thứ hai, không đại diện cho mọi pixel đã hiện.

| Board | Mở | Ảnh trong vùng nhìn sẵn sàng¹ | Lưu | Pan p95 | Zoom p95 | Fit All đủ kích thước | Bộ nhớ |
|---|---:|---:|---:|---:|---:|---:|---:|
| 100 ảnh | 53,4 | 86,2 | 19,5 | 16,8 | 16,8 | — | 307 |
| 500 ảnh | 149 | 215 | 77,8 | 16,8 | 16,8 | — | 388 |
| 1.000 ảnh | 273 | 319 | 145 | 16,8 | 16,8 | — | 398 |
| 5.000 ảnh | 1.314 | 1.348 | 448 | 16,8 | 16,8 | 2.688 | 615 |
| 10.000 ảnh | 2.833 | 2.838 | 875 | 16,8 | 16,8 | 6.010 | 741 |
| 624 ảnh Full HD và 16 video | 598 | 922 | 2.889 | 16,9 | 16,9 | — | 1.050 |
| 125 ảnh, PDF, OBJ, MP4 | 62 | 155 | 22 | 16,8 | 16,8 | — | 556 |

¹ Mốc visibleReady chờ toàn bộ ảnh trong khung ban đầu có naturalWidth. Chưa đo riêng pixel đầu, GPU, ổ tạm hay mở nguội sau khi xóa cache hệ điều hành. Không so số liệu này với audit cũ như thể máy và tải hệ thống giống hệt.

16 video 1080p khởi động nhóm trong 865,5 ms, bỏ 4/3.603 khung, bộ nhớ 1.014 MiB. Bốn clip 4K mất 131,4 ms, bỏ 4/930 khung, bộ nhớ 1.038 MiB. Đây là mẫu ngắn.

## F04 và F05 · Lưu an toàn

- Khi mở, bản Windows ghi nhận định danh và metadata file trước và sau đọc. Lưu kiểm tra lại trước khi đóng gói và dưới khóa liên tiến trình ngay trước khi thay tệp. Đổi tên, thay file cùng kích thước và thời gian sửa, thay file trong lúc đóng gói, tạo trùng đích mới và hai lượt ghi đồng thời có kiểm thử Rust.
- Tệp tạm ở cùng thư mục với đích. Ước lượng chỗ trống cho tất cả tài nguyên kể cả texture và manifest. Sau khi sync, kiểm tra lại thư mục ZIP và đọc manifest tới cuối. Không đọc lại toàn bộ media trên mỗi lần Save. Trường hợp không đo được dung lượng vẫn xử lý lỗi ghi thực tế.
- Chạy native `--cases 100 mixed large`. Đã thử xung đột qua cầu nối Tauri, chọn Keep editing, kiểm tra trạng thái chưa lưu và đọc lại bản trên đĩa. Đối chiếu SHA-256, thứ tự và hình học trên 100, 128 và 640 thẻ, có PDF, 3D, video, loop và note. Kiểm tra bố cục thông báo tại 520 × 440.
- Khóa điều phối các bản Frame cùng hồ sơ. Không có khóa phân tán với máy khác. Phát hiện chỉnh sửa ngoài dựa trên thông tin hệ thống tệp, không đảm bảo với nhà cung cấp đồng bộ có metadata không ổn định hoặc cập nhật bên ngoài đúng lúc thay file. Lỗi thiếu đĩa được mô phỏng qua kiểm thử hạn mức, chưa làm đầy ổ thật.

## F06 và F07 · Versions & storage

- Bản cũ được đọc trước khi thay file. Trên Windows, giữ tay cầm file cũ mở trong khi thay có thể gây lỗi Access denied. Kiểm thử ghi đè, tắt lịch sử, ghim, loại mốc cũ, dùng lại media, thay đổi nội dung khối, mở bản sao và xác minh SHA-256. Nếu bước thay tệp cuối cùng thất bại, lịch sử có thể còn một mốc trùng với file gốc.
- Lịch sử lưu trên máy theo đường dẫn, tách khỏi file chia sẻ. Kho dùng khối 4 MiB, manifest tách khỏi luồng media. Đã thử 13 lần lưu với video trên 4 MiB và note khác nhau. Chưa đo chi phí ghi đè có lưu lịch sử với thư viện nhiều GB. Lượt Save đầu của benchmark tạo tệp mới nên không đo được chi phí đó.
- Native probe kiểm tra lưu, ghim và mở bản sao 100 ảnh, đọc lại media sau khi dọn cache nhàn rỗi. Test Rust giữ tệp có tác vụ đang chạy khi tắt cache. Giao diện kiểm tra với danh sách rỗng, hai và mười mốc ở kích thước 800 × 650 và 520 × 440. Mặc định lịch sử và cache mở lại mỗi loại 2 GiB. Ngân sách cache áp dụng cho board đã đóng, không giới hạn tài nguyên đang dùng.
