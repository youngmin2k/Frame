# PureRef interoperability tests

## Optional external samples

The following test inputs are not bundled. To repeat the compatibility check, put these five files in one scratch directory without renaming them.

- From [mnmly/pureref-to-json at e62524c](https://github.com/mnmly/pureref-to-json/tree/e62524cc4a9640e578041f5219b8c0288ac211f2), use `test-scene-note.pur` and `test-scene-rot-90-2item.pur`. Both identify PureRef 1.11.1 in a 1.10 container. The second contains five image records with three references to earlier images. Its name does not describe its actual transforms.
- From [Vacyyyy/pur-2-file-format at 03bed51](https://github.com/Vacyyyy/pur-2-file-format/tree/03bed514207586ffbbc5130b13051ce6673f1a83/investigation), use `20-note.pur`, `21-group.pur` and `22-drawing.pur`. These check that an unsupported 2.1.3 board fails as a unit.

Set `FRAME_PUR_SAMPLES` to the absolute path of that directory. Run `cargo test --locked --manifest-path src-tauri/Cargo.toml external_pureref_interop -- --ignored`. The test verifies each SHA-256 before import, writes only in a separate temporary directory and checks the sources again afterwards.

## Bundled samples

`S1_redbar.pur` comes from [LazyRef's MIT-licensed fixture set](https://github.com/achrllrogia45/LazyRef/tree/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/legacy). See the accompanying [LICENSE](LICENSE). SHA-256 is `7bab57045484377729093e1451707aa56554b2e15a7c3f8eb892756ddda637b9`.

The [reference measurements](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/legacy-dumps/S1_redbar.tsv) describe one PNG at bytes 224 through 380 inclusive, sized 64 × 48, centered at (500, 375) at scale 15.625. The file header identifies format 1.10. The test never follows paths stored inside this scene.

The [2.1.3 fixture](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/S1_redbar-new.pur) has SHA-256 `be68753861ff6e922b427029160201b211c8b19a2edb3591ddc3c098b10caaaa`. It is distributed under the same [license](LICENSE). The reader uses the [container and Qt field descriptions](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/docs/FORMAT.md). The fixtures are test inputs only.
