# Frame

Frame là bảng tham chiếu đa phương tiện cho Windows, chạy trên Rust, Tauri và WebView2. Theme tối dùng mã `sui2-b8b5cf6-gn-pg-r16-d100-s150-md-fd`. [Supply UI](https://supply.family/ui/) · [Lucide](https://lucide.dev/)

Bộ ảnh trên canvas trống được tạo bằng [Supply UI Patterns](https://supply.family/ui/components/pattern.md).

## File cũ và nội dung lớn

- Trong **Versions & storage**, chọn **Preview** để xem bản trước ở tab khóa, hoặc **Open copy** để sửa và lưu riêng. Bản gốc đang chỉnh vẫn ở tab cũ.
- Export selection cho chọn thu nhỏ phần hình khi vượt 64 triệu pixel hoặc 16.384 px mỗi cạnh. Padding giữ đơn vị pixel đầu ra. Remove Background hỏi trước khi xử lý bản sao nhỏ hơn 32 triệu pixel hoặc tối đa 16.384 px mỗi cạnh.
- Trong bộ lọc Find, bật **Scan small text in large images** để đọc thêm các vùng chồng mép của ảnh lớn bằng Windows OCR. Đóng Find để dừng. Không sửa ảnh và không dịch chữ.
- Nhập lại Pinterest board bỏ qua ID Pin đã có trên canvas. Tối đa 500 Pin mỗi lượt, tùy dữ liệu Pinterest trả về. Tài liệu qua link tối đa 256 MiB, tải ảnh hoặc video gốc tối đa 512 MiB. Với file lớn hơn, tải bằng trình duyệt rồi kéo file vào Frame. EPUB trên 384 MiB cần mở bằng ứng dụng đọc bên ngoài.

## Tìm hình và quản lý thư viện

- Trong Find hoặc Library, bấm biểu tượng bộ lọc để chọn hướng, tỷ lệ, độ dài cạnh lớn và màu gần đúng. Kích thước lấy từ ảnh nguồn. Màu gần đúng dựa trên tối đa sáu màu nổi bật. Frame chỉ phân tích khi dùng bộ lọc, không tự tạo palette trên thẻ.
- Chọn thư mục trong **Library**, chọn kết quả rồi bấm sao. **Favorites** lưu dấu nhận diện nội dung trên máy này. Các bản sao giống hệt cùng được đánh dấu. Đặt tên và bấm **Save filters** để lưu truy vấn động. **Forget** bỏ bộ lọc đã lưu. **Rebuild index** tạo lại chỉ mục khi cần.
- **Find related** tìm file giống hệt bằng SHA-256, cùng URL hoặc ảnh tương tự theo màu, độ tương phản và tỷ lệ. Chọn một kết quả và **Compare** để xem hai thẻ cạnh nhau. Tìm kiếm không thay đổi thẻ. Đóng Library để dừng hàng đợi sau tệp đang đọc.
- Lần kiểm tra Favorites hoặc Identical file đầu có thể đọc toàn bộ media cục bộ. Library phân tích màu của nguồn ảnh mà bộ giải mã đọc được trong giới hạn 24 MiB mỗi tệp và 96 MiB bộ nhớ giải mã. Nguồn web cần tải về trước khi so sánh byte trong Library. Preview của video không đại diện cho tệp gốc.

## Xem nhanh và điều hướng

- **Ctrl+N** mở board mới. Tab hiện từ board thứ hai. Dùng **Ctrl+Tab** hoặc **Ctrl+Shift+Tab** để chuyển, **Ctrl+W** để đóng tab hiện tại hoặc cửa sổ cuối. Mỗi tab giữ riêng lịch sử Undo, camera, lựa chọn và bản nháp. Các tab nền dừng phát media.
- Chọn **Restore previous tabs** trong menu board để mở lại các đường dẫn đã lưu trong phiên trước. Board chưa đặt tên cần lưu riêng. Recovery và Versions mở bản sao trong tab riêng nếu đã có nội dung.

- **Ctrl+K** mở Find a command. Có thể tìm theo tên, phím tắt, tên góc nhìn và một số từ khóa tiếng Việt. Dùng **↑**, **↓**, **Enter** để chạy lệnh.
- Bấm tỷ lệ zoom để mở **Saved views**. Đặt tên, cập nhật vị trí, di chuyển lên xuống và chuyển tới chín góc nhìn đầu bằng **Alt+1** đến **Alt+9**. Phím tắt đi theo vị trí trong danh sách. Chỉnh trong Keyboard shortcuts.
- Giữ **Q** để phóng to thẻ dưới con trỏ hoặc thẻ đang chọn. **Shift+P** trình chiếu theo thứ tự lớp của vùng chọn hoặc các thẻ đang hiện. **Present saved views** trình chiếu theo thứ tự góc nhìn. Dùng phím mũi tên và **Esc** để quay lại.
- **Ctrl+Shift+L** khóa chỉnh sửa canvas trong phiên. Kéo nền để pan, Shift và kéo để quét chọn. Dùng **Unlock canvas** để mở khóa. Khóa vị trí riêng từng thẻ vẫn được giữ.
- **Window opacity** trong menu zoom điều chỉnh độ trong suốt tạm thời trên Windows. Nếu bật xuyên chuột, dùng **Ctrl+Alt+F9** hoặc bấm biểu tượng Frame trong khay hệ thống để thoát. Nếu một trong hai lối thoát không khả dụng, Frame từ chối bật.
- **Video saver** trong menu board làm chậm nhịp khởi động nhóm và tắt preload player web khi nhàn rỗi.

## Chia sẻ và nhập board

- Trong bản chia sẻ, các tệp ảnh, video và audio trùng dữ liệu cùng định dạng sẽ dùng chung một bản lưu. Mọi thẻ vẫn giữ vị trí và ghi chú riêng. Các bản Frame cũ có thể hiển thị tên file chung của các thẻ trùng.
- Mở **Prepare for sharing…** để kiểm tra dung lượng dự kiến, xem nguồn nào cần Internet và lưu tệp mới. **Check links** liên hệ trực tiếp nguồn công khai khi bạn yêu cầu. **Download originals** chỉ tải media trực tiếp tương thích, tối đa 512 MiB mỗi tệp. **Relink** thay nguồn tải cho các thẻ cùng liên kết trong bản sao, giữ link bài gốc. **Add previews** dùng hình đang tải được trên canvas. Với video, đây chỉ là ảnh tĩnh.
- **Board Health** liệt kê tệp thiếu và texture FBX không có sẵn. Dùng **Relink in folder…** để tìm lại tệp. **Versions & storage** quản lý lịch sử trên máy, độc lập với bản sao gửi đi.
- Khi chia sẻ, Frame có thể gộp dữ liệu trùng nhau và giữ tên riêng của từng thẻ. Frame 2.9.38 có thể hiện một tên chung và bỏ tên riêng khi lưu lại. Nếu cần chỉnh trên bản cũ, dùng **Save As** để giữ nguyên file nhận được.
- Với PureRef, mở file `.pur` rồi lưu thành bản sao `.frame`. Frame giữ nguyên file gốc. Board đơn giản do PureRef 2.1.3 hoặc 2.1.4 lưu có thể mở trực tiếp nếu chỉ chứa PNG nhúng, không khóa và mỗi thẻ có thứ tự lớp riêng. Frame giữ vùng cắt hình chữ nhật trong biên ảnh, góc xoay và PNG nguyên gốc. Vùng cắt tự do, nhóm, ghi chú, nét vẽ và ảnh liên kết ngoài chưa được nhập trực tiếp. Giới hạn đọc trực tiếp là 128 MiB dữ liệu scene, 32 MiB mỗi hàng dữ liệu và 8.192 thẻ. Khi gặp nội dung chưa hỗ trợ, Frame từ chối nhập toàn bộ bản 2.1 để tránh mất thẻ.
- Với board khác, nhúng ảnh trong PureRef rồi dùng **Save As → Legacy PureRef scene (.pur)** để tạo một bản sao. Frame đọc bố cục ảnh nhúng 1.10 và 1.11, giữ crop chữ nhật, xoay, lật và thứ tự lớp trong giới hạn hỗ trợ. Ghi chú, nhóm và tệp liên kết ngoài không chuyển sang Frame. Giữ file gốc vì xuất Legacy có thể mất nhóm và nét vẽ.

## Trên canvas

- Kéo thả tệp, kéo liên kết từ trình duyệt, dán bằng **Ctrl+V** hoặc chọn **Link**. Video công khai có thể phát trực tiếp trên canvas khi trang cho phép xem trước. Frame lấy tỷ lệ từ khung hình nguồn.
- Dán link Pinterest hoặc kéo Pin công khai từ trình duyệt để thêm ảnh và video được Pinterest cung cấp cho xem trước. Menu chuột phải có **Open Pin on Pinterest** để mở nguồn.
- Dán link bài đăng X hoặc kéo link từ trình duyệt. Với bài công khai có video, Frame tự tạo thẻ video và giữ link nguồn trong menu **Open on X**.
- Dán URL trang HTTPS để mở thẻ website. Auto detect giữ các trang có video nhúng dưới dạng website và nhận riêng URL video trực tiếp hoặc từ nền tảng hỗ trợ. Rê chuột lên thẻ để cuộn và bấm trong trang, hoặc bấm icon **Open link in browser** ở góc phải để mở trong trình duyệt. Kéo mép ngoài thẻ để di chuyển, giữ **Ctrl** khi cuộn để zoom canvas.
- Chọn một thẻ rồi mở **More selection actions → Replace with link…** để thay nội dung bằng link khác. Frame giữ vùng đặt thẻ, thứ tự lớp, Group và Section. Khi thay video, có thể chọn giữ ghi chú ở các mốc giây và giữ cài đặt loop theo tỷ lệ timeline. **Ctrl+Shift+R** lặp thao tác đã lưu gần nhất trong phiên làm việc, gồm thay link, đổi màu note và chỉnh style Shape. Khi lặp thay link, Frame dùng link và các tùy chọn giữ ghi chú, loop từ lần trước trên thẻ mới chọn.
- Xem ảnh, GIF, APNG, WebP động và video trực tiếp. Thẻ media có góc bo nhẹ. TIFF và PSD có thể tạo ảnh xem trước.
- Mở **Palette** ở vùng thao tác của ảnh hoặc nút **Palette options** trên dải màu. Bấm **Remove palette** để xóa dải màu, hoặc **Extract again** để trích lại. Có thể hoàn tác bằng **Ctrl+Z**.
- Chọn ảnh rồi dùng **Palette**. Frame lấy cả màu chủ đạo lẫn màu nhấn và lưu bộ màu cùng board. Bấm một màu để sao chép mã hex hoặc mở **Use palette colors** để dùng với công cụ vẽ. Bấm **Extract again** trong bảng màu để tính lại palette đã lưu. Với ảnh online, máy chủ cần cho phép trình duyệt đọc pixel.
- Phát âm thanh ngay trên thẻ. Với mô hình glTF, GLB, OBJ, STL, PLY, FBX, 3MF hoặc USDZ tương thích, bấm **Orbit**, kéo để xoay và cuộn hoặc dùng nút zoom để phóng to mô hình. Bấm **Done** để quay về canvas.
- Audio và video mặc định tắt tiếng. Video chạy khi rê chuột, chọn riêng một video hoặc quét chọn một cụm. Khi phát cụm, preview video web thay đổi độ phân giải theo kích thước thẻ và ưu tiên độ mượt cho thẻ đang thao tác. Clip cục bộ ở ngoài vùng nhìn đủ lâu sẽ nhả bộ giải mã rồi tiếp tục ở vị trí cũ khi quay lại. Nút loa bật hoặc tắt âm thanh của từng thẻ.
- Lật từng trang PDF trên thẻ. Cuộn TXT, Markdown và mã nguồn hoặc đọc CSV/TSV dưới dạng bảng. Thẻ hiển thị **Preview excerpt** khi tài liệu vượt giới hạn xem trước. **Open original file** trong menu chuột phải mở bản đầy đủ bằng ứng dụng mặc định.
- Frame xem trước EXR RGB/RGBA, dùng thumbnail nhúng cho các file Office, OpenDocument, ORA, Krita, PSB và Blender tương thích. HEIC và Camera RAW dùng khả năng xem trước có trên Windows. Khi chưa có preview, thẻ vẫn giữ file gốc trong board. Với video local cần đổi định dạng, **Create playback copy…** tạo thêm thẻ cạnh file gốc khi Windows có thể giải mã clip.
- Kéo từ vùng trống để quét chọn. Giữ **Shift** để chọn thêm. **Ctrl+D** nhân bản vùng chọn. **Ctrl+Z** hoàn tác, **Ctrl+Shift+Z** làm lại.
- Kéo góc khung chọn chung để scale nhiều thẻ cùng tỷ lệ quanh góc đối diện. Dùng **Ctrl+Shift+]** để đưa vùng chọn lên trên cùng hoặc **Ctrl+Shift+[** để đưa xuống dưới cùng. Chọn thẻ giữ nguyên thứ tự lớp.
- Khi kéo thẻ, cụm thẻ hoặc Section đến gần thẻ khác, Frame hít theo mép hoặc tâm và hiện đường căn. Giữ **Alt** trong lúc kéo để di chuyển tự do.
- Note đổi màu nền khi được chọn. Nhấp đúp vào note rồi kéo qua chữ để thấy vùng ký tự được bôi tím. Kéo một cạnh để chỉnh riêng chiều rộng hoặc chiều cao của khung chữ, hoặc kéo góc để thu phóng cả note theo tỷ lệ.
- Nhấn **Ctrl+F** để tìm tên thẻ, tên file, URL, ghi chú và mốc video, có hoặc không dấu. Dùng **↑ / ↓** để duyệt và **Enter** để nhảy tới kết quả. Kết quả ghi chú video tạm dừng clip ở timestamp tương ứng.
- Dùng **Ctrl+G** để gom vùng chọn thành một nhóm và **Ctrl+Shift+G** để tách. **Ctrl+click** chọn riêng một thẻ trong nhóm.
- Chọn **Section** trên thanh công cụ hoặc nhấn **Shift+S**, rồi kéo một vùng trên canvas. Nhấp đúp tên để đổi tên, bấm chấm màu cạnh tên để đổi màu, kéo nhãn để di chuyển hoặc kéo cạnh để đổi kích thước. Kéo thẻ vào hoặc ra khỏi vùng để cập nhật thành viên. Mở **Organize board** để đi tới Section hoặc lưu góc nhìn trong **Saved views**. Dùng **Ctrl+Shift+I** để chỉ hiện vùng chọn và **Esc** để thoát.
- Chọn một hoặc hai clip rồi mở **Motion Review** để tua, đổi tốc độ phát và đặt loop. Với hai clip, tua từng clip và bấm **Set sync point** để căn chung hai mốc. Bước từng frame dùng timestamp của video cục bộ tương thích.
- Mở **Board Health** từ menu tên board để kiểm tra kích thước dự kiến của media nhúng, dung lượng file đã lưu, các link cần Internet và nguồn bị thiếu. Frame tự tạo bản khôi phục khi board có thay đổi. Sau khi mở một **Recovery copy**, lưu nó thành bản mới bằng **Save**.
- Trong menu tên board, chọn **Organize board → Saved views** để lưu một góc nhìn theo tên và quay lại đúng tâm, mức zoom. Dùng **Ctrl+Shift+I** để xem riêng vùng chọn.
- Khi thả chuột sau khi quét chọn, các video trong vùng nhìn tự phát theo nhóm nhỏ, ưu tiên gần tâm canvas. Cuộn chúng ra khỏi khung nhìn để tạm dừng, hoặc bỏ chọn để kết thúc phát theo vùng quét.
- Frame lưu khung hình xem trước của video phát qua trình phát web trong bộ nhớ đệm trên máy. Khi mở lại board, thẻ có thể hiện hình trước khi video tải xong. Frame giữ tối đa hai trình phát web vừa dùng trong bốn giây để rê qua lại nhanh hơn.
- Thanh công cụ ngang có **Pen**, **Shape**, **Text** và **Section**. Nhấn **P** để vẽ bút, **M** cho marker, **E** để quét xóa nét và hình, **S** để vẽ hình và **T** để bấm lên canvas rồi gõ ghi chú. Nhấn **V** hoặc **Esc** để trở về chế độ chọn thẻ.
- Khi bật công cụ, hàng tuỳ chọn phía trên cho phép đổi màu và độ dày nét của Pen hoặc Marker. Độ dày nét tính theo canvas, nhất quán giữa các mức zoom. Trong hàng tuỳ chọn **Text**, dùng **Text color** để đổi màu chữ và **Box color** để đổi nền note.
- Bật **Shape** để tìm và chọn kiểu hình hoặc bấm **Style** để đặt màu nền, màu viền và độ dày viền cho hình mới. Khi chọn Text hoặc Shape, thanh định dạng xuất hiện cạnh thẻ. Nhấp đúp hình chữ nhật, ellipse, hình thoi hoặc tam giác để nhập nhãn trực tiếp. Có thể đổi màu, cỡ chữ, in đậm và căn lề cho Text và nhãn hình.
- Kéo chuột phải để di chuyển cửa sổ. Kéo chuột giữa hoặc giữ **Space** để di chuyển canvas. Cuộn hoặc giữ **Ctrl+Space** và kéo để thu phóng.
- Chọn video rồi bấm **Loop** hoặc nhấp đúp để đặt hai mốc. Khả năng phát tệp phụ thuộc codec mà WebView2 hỗ trợ. Với video yêu cầu đăng nhập, có DRM hoặc bị giới hạn xem trước, thẻ video có nút **Open video page** để mở trang nguồn.
- Rê chuột lên thẻ video để hiện **Play/Pause**, timeline và dấu ghi chú. Khi chỉ chọn thẻ, video phát với các nút ẩn. Tua tới khung hình rồi bấm **Add note at playhead** để ghi chú. Bấm trái vào dấu để xem và nhảy tới mốc. Bấm phải để **Edit note** hoặc **Delete note**.
- Bấm icon camera **Capture frame** trên thẻ video hoặc trong bảng **Loop** để thêm ảnh PNG cạnh video. Ảnh giữ độ phân giải của khung hình đang giải mã, kể cả khi thẻ được thu nhỏ. Video trực tuyến phụ thuộc độ phân giải và quyền chụp của nguồn phát.
- Chọn một thẻ ảnh rồi mở **More selection actions** để **Export as PNG…** hoặc **Export as JPG…**. Menu chuột phải của ảnh cũng có **Export image**. PNG giữ nền trong suốt. JPG dùng nền trắng và nén ở chất lượng cao.
- Chọn video cục bộ rồi mở **More selection actions → Compress video** để nén ở mức 1080p hoặc 720p. Frame chỉ thay clip trên bảng khi kết quả nhỏ hơn, giữ nguyên tệp nguồn, ghi chú và loop. Các video đã nén được lưu bên trong `.frame` khi bấm **Save**.

**Save** và **Save As** lưu bảng cùng ảnh, video, audio, mô hình và các tệp nguồn cục bộ vào một file `.frame`. Khi chia sẻ, nên dùng cùng phiên bản Frame để giữ các tính năng mới. Tài nguyên chỉ có URL vẫn cần Internet. Với nguồn hỗ trợ, lưu bản gốc trên thẻ trước khi lưu board. **Save offline preview** chỉ lưu hình xem trước, kể cả với video. Khi lưu bảng cũ hoặc bảng AnimRef `.purgif`, Frame đóng gói các tệp nguồn hiện có.

Nếu một cửa sổ khác đã lưu hoặc di chuyển board, bản Windows kiểm tra phiên bản trên đĩa và cho phép tiếp tục chỉnh sửa, lưu thành bản sao hoặc tải lại. Tải lại có thể bỏ thay đổi chưa lưu sau khi xác nhận. Các cửa sổ Frame cùng hồ sơ Windows phối hợp khi ghi. Với ổ mạng, đồng bộ đám mây hoặc trình sửa ngoài, nên lưu bản sao nếu có nhiều người cùng làm việc.

Với bản cài Windows, Frame tự đăng ký icon tài liệu `.frame` và thao tác mở bằng nhấp đúp khi Windows chưa có ứng dụng mặc định cho đuôi này. Nếu Windows đã chọn bản Frame đang dùng qua **Open with**, Frame cập nhật icon Giấy than cho liên kết đó. Với bản portable, mở menu tên board → **Associate .frame files with Windows**. Nếu Windows đang dùng một ứng dụng khác cho `.frame`, chọn Frame trong **Default apps**. Dùng lại tùy chọn trong app nếu chuyển `Frame.exe` portable sang thư mục khác.

### Lịch sử và dung lượng

Chọn **Versions & storage** trong menu tên board. Khi lưu đè một board đã đóng gói, Frame giữ bản trước trên máy theo đường dẫn của file. Chọn **Pin** để giữ lại hoặc **Open copy** để mở một bản sao. Lần lưu đầu của bản sao cần tên file mới. Lịch sử không đi kèm file gửi và không tự chuyển khi bạn đổi tên hoặc di chuyển board.

Lịch sử mặc định giữ tối đa 10 mốc tự động mỗi board trong ngân sách chung 2 GiB. Mốc ghim có thể chiếm hết hạn mức. Đổi hạn mức hoặc tắt trong **Storage on this computer**. Tắt lịch sử giữ nguyên các bản đã lưu. **Reopen cache limit** giới hạn kích thước board cuối được giữ sẵn để mở lại. **Clear idle cache** giải phóng cache board không dùng, giữ các thẻ đang mở, tệp đang chuyển, bản khôi phục và lịch sử.

## Chạy và đóng gói

Cần Node.js 22.12 trở lên, Rust stable, MSVC với Windows SDK và Microsoft Edge WebView2 Runtime.

```sh
npm ci
npm start
npm run package
```

Bản portable nằm trong thư mục `out/frame-<version>/`. Mở trực tiếp `Frame.exe` trên máy có WebView2 Runtime. Bản Electron cũ vẫn có thể chạy bằng `npm run start:electron`.

Chạy `npm run package:setup` để tạo thêm `FrameSetup.exe` cho Windows x64 trong cùng thư mục. Bộ cài dùng tài khoản Windows hiện tại và thêm Frame vào Start Menu. Có thể tải cả bộ cài lẫn bản portable từ [GitHub Releases](https://github.com/youngmin2k/Frame/releases/latest).

Dùng **Check for updates…** trong menu tên board để cập nhật bản portable hoặc bản cài Windows từ [GitHub Releases](https://github.com/youngmin2k/Frame/releases). Từ 2.9.4, Frame kiểm tra bằng `Frame-update.json` và tải trực tiếp từ trang phát hành công khai, không dùng hạn mức GitHub API hay cần token. Frame xác minh SHA-256, thay `Frame.exe` trong thư mục hiện tại rồi mở lại board đã lưu. Với bản cài, Frame cũng cập nhật phiên bản hiển thị trong danh sách ứng dụng Windows.

Frame phát triển từ [AnimRef](https://github.com/lettucegoblin/AnimRef) của lettucegoblin theo [giấy phép MIT](../LICENSE).
