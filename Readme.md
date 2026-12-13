# Frame

Frame is a Windows reference board for artists and designers. Drop images, videos, 3D models, and PDFs onto an infinite canvas, then keep it pinned above your work.

[Download for Windows x64](https://github.com/youngmin2k/Frame/releases/latest) · [Vietnamese guide](docs/guide.vi.md) · [Report a bug](https://github.com/youngmin2k/Frame/issues/new)

## What you can do

- **Study motion.** Play clips side by side, sync key moments, loop a range, and pin notes to the timeline.
- **Explore details.** Orbit a 3D model, flip through a PDF, or extract a color palette from an image without leaving the board.
- **Organize references.** Arrange cards with Auto layout, collapse sections into previews, and sketch directly on the canvas.
- **Share one file.** Save the board and its local media in a single `.frame` file. Web links still need an internet connection.

## Get started

Run `FrameSetup.exe` or extract the portable ZIP and open `Frame.exe`. Both use Microsoft Edge WebView2. Drag in files or paste a link with **Ctrl+V**. Hover over a video to play it, or drag to select several clips and watch them together.

## Build from source

Install Node.js 22.12+, stable Rust, MSVC with the Windows SDK, and the WebView2 Runtime.

```sh
npm ci
npm start
```

Run `npm run package` for the portable build or `npm run package:setup` for the installer.

Built with Rust and Tauri. Based on [AnimRef](https://github.com/lettucegoblin/AnimRef) by lettucegoblin. [MIT License](LICENSE).
