// Compiled only inside the temporary benchmark checkout by cutout.py.
#[test]
fn compare_cutout_tiles() {
    use std::time::Instant;
    let home = PathBuf::from(std::env::var_os("FRAME_CUTOUT_HOME").unwrap());
    let mode = Mode::parse(&std::env::var("FRAME_CUTOUT_MODE").unwrap()).unwrap();
    let tiled = std::env::var("FRAME_CUTOUT_TILES").unwrap() == "1";
    let cache = ModelCache::new(&home, mode);
    assert!(tauri::async_runtime::block_on(cache.has_runtime()).unwrap());
    let weights = tauri::async_runtime::block_on(cache.local_weights())
        .unwrap()
        .unwrap();
    let mut engine = Engine::default();
    let mut run = |image| segment(&mut engine, &cache.runtime, &weights, mode, image);
    for name in ["astronaut", "chelsea", "soft", "low-contrast"] {
        let path = home.join(format!("{name}.png"));
        let (image, _) = decode_image(&path).unwrap();
        let (w, h) = image.dimensions();
        assert_eq!(u64::from(w) * u64::from(h), MAX_PIXELS);
        let start = Instant::now();
        let result = if !tiled {
            run(image)
        } else {
            // Four independent tiles with a 256 px halo. Discard the outer
            // halo at each join. This experiment never runs in Frame itself.
            let mut output = RgbaImage::new(w, h);
            let mut failure = None;
            for y in [0, h / 2] {
                for x in [0, w / 2] {
                    let left = x.saturating_sub(256);
                    let top = y.saturating_sub(256);
                    let tile =
                        image::imageops::crop_imm(&image, left, top, w / 2 + 256, h / 2 + 256);
                    match run(tile.to_image()) {
                        Ok(pixels) => {
                            let center =
                                image::imageops::crop_imm(&pixels, x - left, y - top, w / 2, h / 2);
                            image::imageops::replace(&mut output, &*center, x.into(), y.into());
                        }
                        Err(e) => failure = Some(e),
                    }
                }
            }
            failure.map_or(Ok(output), Err)
        };
        let ms = start.elapsed().as_secs_f64() * 1000.;
        match result {
            Ok(output) => {
                let mask =
                    GrayImage::from_fn(w, h, |x, y| image::Luma([output.get_pixel(x, y)[3]]));
                mask.save(home.join(format!("{name}-alpha.png"))).unwrap();
                println!("RESULT {name} {ms:.1} ok");
            }
            Err(reason) => println!("RESULT {name} {ms:.1} {reason}"),
        }
    }
}
