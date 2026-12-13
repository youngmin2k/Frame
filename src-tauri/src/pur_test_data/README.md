# PureRef interoperability tests

`S1_redbar.pur` comes from [LazyRef's MIT-licensed fixture set](https://github.com/achrllrogia45/LazyRef/tree/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/legacy). See the accompanying [LICENSE](LICENSE). SHA-256 is `7bab57045484377729093e1451707aa56554b2e15a7c3f8eb892756ddda637b9`.

The [reference measurements](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/legacy-dumps/S1_redbar.tsv) describe one PNG at bytes 224 through 380 inclusive, sized 64 × 48, centered at (500, 375) at scale 15.625. The file header identifies format 1.10. The test never follows paths stored inside this scene.

The [2.1.3 fixture](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/crates/purcore/tests/fixtures/S1_redbar-new.pur) has SHA-256 `be68753861ff6e922b427029160201b211c8b19a2edb3591ddc3c098b10caaaa`. It is distributed under the same [license](LICENSE). The reader uses the [container and Qt field descriptions](https://github.com/achrllrogia45/LazyRef/blob/e59ff1fb63a7ad3b4c6d52b0ab2de540e957b654/docs/FORMAT.md). The fixtures are test inputs only.
