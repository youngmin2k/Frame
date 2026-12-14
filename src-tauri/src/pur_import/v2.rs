//! Verified subset of the PureRef 2.1 container. See pur_test_data/README.md.
//! A board with unsupported content falls back as a unit. Never load linked
//! files or execute statements from the scene.
use super::{ImageItem, LEGACY, Omissions, Reader, Result, filename, geometry};
use md5::{Digest, Md5};
use rusqlite::{Connection, config::DbConfig, limits::Limit};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
};

const MAX_DB: usize = 128 * 1024 * 1024;
const MAX_CARDS: usize = 8192;
const INVALID: &str =
    "This PureRef file is incomplete or damaged. Try opening the original in PureRef.";

// PureRef's format checksum detects accidental corruption, not authenticity.
fn checksum_matches(bytes: &[u8], expected: &str) -> bool {
    let actual: String = Md5::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    expected.eq_ignore_ascii_case(&actual)
}

fn database(mut reader: Reader) -> Result<Connection> {
    // The prefix of the database is stored after its tail. Read the envelope
    // exactly once, check its checksum, then deserialize from the same bytes.
    reader.seek(14)?;
    let size = usize::try_from(reader.u64()?).map_err(|_| LEGACY)?;
    if !(4096..=MAX_DB).contains(&size) {
        return Err(format!(
            "Direct PureRef 2.1 import supports up to 128 MiB of scene data. {LEGACY}"
        ));
    }
    if !matches!(reader.string()?.as_str(), "2.1.3" | "2.1.4") {
        return Err(LEGACY.into());
    }
    let checksum = reader.string()?;
    if reader.position()? != 104
        || reader.end < 108 + size as u64
        || reader.end > (size + 108 + 8 * 1024 * 1024) as u64
    {
        return Err(INVALID.into());
    }
    let mut data = vec![0; reader.end as usize - 104];
    reader.file.read_exact(&mut data).map_err(|_| INVALID)?;
    let offset = 108usize
        .checked_add(u32::from_be_bytes(data[..4].try_into().unwrap()) as usize)
        .ok_or(INVALID)?;
    if offset > size || reader.end != (size + offset) as u64 || !checksum_matches(&data, &checksum)
    {
        return Err(INVALID.into());
    }
    let head = &data[size - 104..];
    if !head.starts_with(b"SQLite format 3\0") || head[18..20] != [1, 1] {
        return Err(LEGACY.into());
    }
    let mut db = Connection::open_in_memory().map_err(crate::err)?;
    db.deserialize_read_exact(
        "main",
        head.chain(&data[offset - 104..size - 104]),
        size,
        true,
    )
    .map_err(|_| INVALID)?;
    configure(&mut db).map_err(|_| INVALID)?;
    Ok(db)
}

fn configure(db: &mut Connection) -> rusqlite::Result<()> {
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 32 * 1024 * 1024)?;
    db.set_limit(Limit::SQLITE_LIMIT_COLUMN, 64)?;
    let mut ticks = 0;
    db.progress_handler(
        10000,
        Some(move || {
            ticks += 1;
            ticks > 2000
        }),
    )?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA cell_size_check=ON; PRAGMA temp_store=MEMORY;")?;
    Ok(())
}

// Qt variants are byte strings encoded in Latin-1 and stored as SQLite TEXT.
fn variant(row: &rusqlite::Row<'_>, col: usize) -> Option<Vec<u8>> {
    let value = row.get_ref(col).ok()?.as_str().ok()?;
    if value.len() > 512 {
        return None;
    }
    value
        .chars()
        .map(|c| u8::try_from(c).ok())
        .collect::<Option<Vec<_>>>()
}

fn matrix(row: &rusqlite::Row<'_>, col: usize) -> Option<[f64; 6]> {
    let data = variant(row, col)?;
    let bytes = data.strip_prefix(&[0, 0, 0, 80, 0])?;
    if bytes.len() != 72 {
        return None;
    }
    let mut values = [0.; 9];
    for (dst, src) in values.iter_mut().zip(bytes.chunks_exact(8)) {
        *dst = f64::from_be_bytes(src.try_into().ok()?);
    }
    let [a, b, p, c, d, q, x, y, w] = values;
    (p == 0. && q == 0. && w == 1.).then_some([a, b, c, d, x, y])
}

// Qt records a move followed by four lines in coordinates relative to the
// original image center. Never approximate a mask by its bounding box.
fn rectangular_crop(data: &[u8], w: f64, h: f64) -> Option<[f64; 4]> {
    let path = data.strip_prefix(b"\0\0\x04\0\0\0\0\0\rQPainterPath\0\0\0\0\x05")?;
    if path.len() != 108 || path[100..] != [0; 8] {
        return None;
    }
    let mut corners = [(0., 0.); 5];
    for (i, point) in path[..100].chunks_exact(20).enumerate() {
        if point[..4] != u32::from(i != 0).to_be_bytes() {
            return None;
        }
        corners[i] = (
            f64::from_be_bytes(point[4..12].try_into().ok()?),
            f64::from_be_bytes(point[12..20].try_into().ok()?),
        );
    }
    let (left, top) = corners[0];
    let (right, bottom) = corners[2];
    (left >= -w
        && left < right
        && right <= w
        && top >= -h
        && top < bottom
        && bottom <= h
        && corners[1] == (right, top)
        && corners[3] == (left, bottom)
        && corners[4] == corners[0])
        .then_some([left, top, right, bottom])
}

fn read_cards(db: &Connection, directory: &Path) -> Result<Vec<Value>> {
    // Require ordinary tables. Reject groups, notes and drawings up front
    // rather than returning a board that silently drops references.
    let supported: bool = db.query_row(
        "SELECT COUNT(*)=7 AND SUM(type='table' AND sql LIKE 'CREATE TABLE %'
          AND name IN ('images','items','items_images','metadata','items_groups','items_drawings','items_notes'))=7
          FROM sqlite_schema",
        [], |r| r.get(0)).map_err(|_| INVALID)?;
    if !supported {
        return Err(LEGACY.into());
    }
    let (count, images, groups, notes, drawings): (u32, u32, bool, bool, bool) = db
        .query_row(
            "SELECT (SELECT COUNT(*) FROM items), (SELECT COUNT(*) FROM items_images),
          EXISTS(SELECT 1 FROM items_groups), EXISTS(SELECT 1 FROM items_notes),
          EXISTS(SELECT 1 FROM items_drawings)",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .map_err(|_| LEGACY)?;
    if groups || notes || drawings {
        let kinds = [(groups, "groups"), (notes, "notes"), (drawings, "drawings")]
            .into_iter()
            .filter_map(|(present, label)| present.then_some(label))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!(
            "Frame can't import {kinds}. In PureRef, use Save As → Legacy for an image-only copy."
        ));
    }
    if count != images || !(1..=MAX_CARDS).contains(&(count as usize)) {
        return Err(LEGACY.into());
    }
    let count = count as usize;
    let mut stmt = db
        .prepare(
            "SELECT i.id,i.z,i.transform,ii.image_transform,ii.image_bounds,ii.image,
          substr(i.name,1,512),EXISTS(SELECT 1 FROM images a WHERE a.id=ii.image AND a.source_type=2)
          FROM items i JOIN items_images ii ON ii.id=i.id
          WHERE i.parent=-1 AND i.opacity=1 AND i.locked=0 AND COALESCE(i.comment,'')=''
          AND ii.flags=1 AND ii.playback_state=0 AND ii.playback_frame=0
          AND length(CAST(i.transform AS BLOB))<=512
          AND length(CAST(ii.image_transform AS BLOB))<=512
          AND length(CAST(ii.image_bounds AS BLOB))<=512
          ORDER BY i.z LIMIT 8193",
        )
        .map_err(|_| LEGACY)?;
    let mut originals = db
        .prepare(
            "SELECT width,height,data,checksum FROM images
         WHERE id=?1 AND format='PNG' AND source_type=1",
        )
        .map_err(|_| LEGACY)?;
    let mut rows = stmt.query([]).map_err(|_| INVALID)?;
    let mut ids = HashSet::new();
    let mut assets = HashMap::new();
    let mut elements = Vec::new();
    let mut last_z = f64::NEG_INFINITY;
    while let Some(row) = rows.next().map_err(|_| INVALID)? {
        if row.get::<_, bool>(7).map_err(|_| INVALID)? {
            return Err(
                "Embed linked images in PureRef, then use Save As → Legacy to create a copy."
                    .into(),
            );
        }
        let id = row.get::<_, u32>(0).map_err(|_| INVALID)?;
        let z = row.get::<_, f64>(1).map_err(|_| INVALID)?;
        if !ids.insert(id) || !z.is_finite() || z <= last_z || elements.len() >= count {
            return Err(LEGACY.into());
        }
        last_z = z;
        let asset_id = row.get::<_, u32>(5).map_err(|_| INVALID)?;
        let mut item = ImageItem {
            id,
            z,
            name: row
                .get::<_, Option<String>>(6)
                .map_err(|_| INVALID)?
                .unwrap_or_default(),
            source: String::new(),
            matrix: matrix(row, 2).ok_or(LEGACY)?,
            crop: None,
        };
        if let std::collections::hash_map::Entry::Vacant(slot) = assets.entry(asset_id) {
            let mut rows = originals.query([asset_id]).map_err(|_| INVALID)?;
            let asset = rows.next().map_err(|_| LEGACY)?.ok_or(LEGACY)?;
            let width = asset.get::<_, u32>(0).map_err(|_| INVALID)?;
            let height = asset.get::<_, u32>(1).map_err(|_| INVALID)?;
            let png = asset
                .get_ref(2)
                .map_err(|_| INVALID)?
                .as_blob()
                .map_err(|_| INVALID)?;
            let checksum = asset.get::<_, String>(3).map_err(|_| INVALID)?;
            if width.max(height) > 16384 || u64::from(width) * u64::from(height) > 64000000 {
                return Err(LEGACY.into());
            }
            if !png.starts_with(&super::PNG)
                || !checksum_matches(png, &checksum)
                || image::ImageReader::with_format(
                    std::io::Cursor::new(png),
                    image::ImageFormat::Png,
                )
                .into_dimensions()
                .ok()
                    != Some((width, height))
            {
                return Err(INVALID.into());
            }
            let file = directory.join(format!("Ref {asset_id} - {}", filename(&item)));
            std::fs::File::create_new(&file)
                .and_then(|mut f| f.write_all(png))
                .map_err(crate::err)?;
            if rows.next().map_err(|_| INVALID)?.is_some() {
                return Err(INVALID.into());
            }
            slot.insert((file, width, height));
        }
        let (file, width, height) = &assets[&asset_id];
        let (w, h) = (f64::from(*width) / 2., f64::from(*height) / 2.);
        if matrix(row, 3) != Some([1., 0., 0., 1., -w, -h]) {
            return Err(LEGACY.into());
        }
        item.crop = Some(rectangular_crop(&variant(row, 4).ok_or(LEGACY)?, w, h).ok_or(LEGACY)?);
        let mut card = geometry(&item, *width, *height).ok_or(LEGACY)?;
        card["path"] = json!(file);
        elements.push(card);
    }
    if elements.len() != count {
        return Err(LEGACY.into());
    }
    Ok(elements)
}

pub(super) fn import(reader: Reader, cache: &Path) -> Result<(Value, PathBuf, Omissions)> {
    let db = database(reader)?;
    let folder = tempfile::Builder::new()
        .prefix("pur-")
        .tempdir_in(cache)
        .map_err(crate::err)?;
    let elements = read_cards(&db, folder.path())?;
    Ok((
        json!({"format":"frame","version":1,"elements":elements}),
        folder.keep(),
        Omissions::default(),
    ))
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use std::fs;
    use std::io::Read;

    const MODERN: &[u8] = include_bytes!("../pur_test_data/S1_redbar-new.pur");
    const LEGACY_SCENE: &[u8] = include_bytes!("../pur_test_data/S1_redbar.pur");

    fn fixture_db() -> Connection {
        let size = u64::from_be_bytes(MODERN[14..22].try_into().unwrap()) as usize;
        let start = MODERN.len() - size;
        let mut db = Connection::open_in_memory().unwrap();
        db.deserialize_read_exact(
            "main",
            MODERN[size..].chain(&MODERN[start..size]),
            size,
            false,
        )
        .unwrap();
        db
    }

    #[test]
    fn refuses_non_rectangular_masks_and_invalid_crop_paths() {
        let original = fixture_db()
            .query_row("SELECT image_bounds FROM items_images", [], |r| {
                Ok(super::variant(r, 0).unwrap())
            })
            .unwrap();
        let read = |bytes: &[u8]| super::rectangular_crop(bytes, 32., 24.);
        assert_eq!(read(&original), Some([-32., -24., 32., 24.]));
        for end in 0..original.len() {
            assert_eq!(read(&original[..end]), None);
        }
        for index in [25, 29, 49, 69, 89, 109, 133] {
            let mut malformed = original.clone();
            malformed[index] ^= 1;
            assert_eq!(read(&malformed), None);
        }
        for (points, x) in [
            (&[1][..], 31.),
            (&[4], 0.),
            (&[1, 2], 33.),
            (&[1, 2], -32.),
            (&[1, 2], f64::NAN),
            (&[0, 3, 4], f64::NEG_INFINITY),
        ] {
            let mut path = original.clone();
            for index in points {
                let offset = 30 + 20 * index;
                path[offset..offset + 8].copy_from_slice(&x.to_be_bytes());
            }
            assert_eq!(read(&path), None);
        }
    }

    #[test]
    fn preserves_rectangular_crop_and_original_png() {
        let mut db = fixture_db();
        let mut bounds = db
            .query_row("SELECT image_bounds FROM items_images", [], |r| {
                Ok(super::variant(r, 0).unwrap())
            })
            .unwrap();
        // Source pixels (8,6)..(40,30) of a 64 × 48 PNG, in centered Qt coordinates.
        let vertices = [
            (-24f64, -18f64),
            (8., -18.),
            (8., 6.),
            (-24., 6.),
            (-24., -18.),
        ];
        for (point, (x, y)) in bounds[26..126].chunks_exact_mut(20).zip(vertices) {
            point[4..12].copy_from_slice(&x.to_be_bytes());
            point[12..20].copy_from_slice(&y.to_be_bytes());
        }
        let encoded: String = bounds.into_iter().map(char::from).collect();
        db.execute("UPDATE items_images SET image_bounds=?1", [encoded])
            .unwrap();
        super::configure(&mut db).unwrap();
        let temp = tempfile::tempdir().unwrap();
        let cards = super::read_cards(&db, temp.path()).unwrap();
        let card = &cards[0];
        assert_eq!(
            card["imageView"]["crop"],
            serde_json::json!({"x":0.125,"y":0.125,"w":0.5,"h":0.5})
        );
        for (key, value) in [("x", 125.), ("y", 93.75), ("width", 500.), ("height", 375.)] {
            assert_eq!(card[key], value);
        }
        assert_eq!(
            fs::read(card["path"].as_str().unwrap()).unwrap(),
            &LEGACY_SCENE[224..381]
        );
    }

    #[test]
    fn v213_matches_legacy_scene_and_preserves_originals() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("input.pur");
        let mut cards = Vec::new();
        for input in [LEGACY_SCENE, MODERN] {
            fs::write(&path, input).unwrap();
            let (data, _, _) = super::super::import(&path, folder.path()).unwrap();
            assert_eq!(data["elements"].as_array().unwrap().len(), 1);
            let mut card = data["elements"][0].clone();
            assert_eq!(
                fs::read(card["path"].as_str().unwrap()).unwrap(),
                &LEGACY_SCENE[224..381]
            );
            card.as_object_mut().unwrap().remove("path");
            cards.push(card);
            assert_eq!(fs::read(&path).unwrap(), input);
        }
        assert_eq!(cards[0], cards[1]);
    }

    #[test]
    fn refuses_truncated_corrupt_or_unverified_envelopes() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("input.pur");
        for index in [21, 35, 50, 107, 1807, MODERN.len() - 1] {
            let mut damaged = MODERN.to_vec();
            damaged[index] ^= 1;
            fs::write(&path, &damaged).unwrap();
            assert!(super::super::import(&path, folder.path()).is_err());
            assert_eq!(fs::read(&path).unwrap(), damaged);
        }
        fs::write(&path, &MODERN[..MODERN.len() - 32]).unwrap();
        assert!(super::super::import(&path, folder.path()).is_err());
        assert_eq!(folder.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn linked_images_request_embedding_without_extracting_assets() {
        let mut db = fixture_db();
        db.execute_batch("UPDATE images SET source_type=2,data=NULL")
            .unwrap();
        super::configure(&mut db).unwrap();
        let temp = tempfile::tempdir().unwrap();
        let message = super::read_cards(&db, temp.path()).unwrap_err();
        assert!(message.contains("linked images") && message.contains("Legacy"));
        assert_eq!(temp.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn rejects_unverified_content_without_returning_partial_cards() {
        for change in [
            "UPDATE images SET source_type=99",
            "UPDATE items SET parent=3",
            "UPDATE items SET comment='A note'",
            "UPDATE items_images SET image_bounds='unknown'",
            "UPDATE images SET checksum='bad'",
            "UPDATE images SET format='JPEG'",
            "UPDATE items SET transform='unknown'",
            "DELETE FROM items_images",
            "CREATE VIEW extra AS SELECT * FROM images",
        ] {
            let folder = tempfile::tempdir().unwrap();
            let mut db = fixture_db();
            db.execute_batch(change).unwrap();
            super::configure(&mut db).unwrap();
            assert!(db.execute_batch("DELETE FROM items").is_err());
            assert!(super::read_cards(&db, folder.path()).is_err(), "{change}");
        }
    }
}
