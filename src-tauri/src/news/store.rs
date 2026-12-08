use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::json;

use super::{EditionDto, NewsItemDto};

pub struct StoredItem {
    pub url: String,
    pub title: String,
    pub summary: String,
    pub summary_source: String,
    pub source: String,
    pub category: String,
    pub published_at: Option<String>,
    pub heat: f64,
    pub headline: bool,
    pub lang: String,
    pub image: Option<String>,
    pub video: Option<String>,
}

pub struct EditionRecord {
    pub edition_date: String,
    pub generated_at: String,
    pub summary_engine: Option<String>,
    pub fetched_at: String,
    pub items: Vec<StoredItem>,
}

pub fn replace_edition(conn: &mut Connection, edition: &EditionRecord) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM news_item WHERE edition_date = ?1",
        [&edition.edition_date],
    )?;
    tx.execute(
        "DELETE FROM news_edition WHERE edition_date = ?1",
        [&edition.edition_date],
    )?;
    tx.execute(
        "INSERT INTO news_edition (edition_date, generated_at, summary_engine, item_count, fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            edition.edition_date,
            edition.generated_at,
            edition.summary_engine,
            edition.items.len() as i64,
            edition.fetched_at,
        ],
    )?;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO news_item
             (edition_date, url, title, summary, summary_source, source, category, published_at, heat, headline, lang, image, video)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        )?;
        for item in &edition.items {
            stmt.execute(params![
                edition.edition_date,
                item.url,
                item.title,
                item.summary,
                item.summary_source,
                item.source,
                item.category,
                item.published_at,
                item.heat,
                item.headline as i64,
                item.lang,
                item.image,
                item.video,
            ])?;
        }
    }
    tx.commit()
}

pub fn max_edition(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT MAX(edition_date) FROM news_edition", [], |row| {
        row.get::<_, Option<String>>(0)
    })
}

pub fn purge_before(conn: &Connection, cutoff_date: &str) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM news_item WHERE edition_date < ?1",
        [cutoff_date],
    )?;
    conn.execute(
        "DELETE FROM news_edition WHERE edition_date < ?1",
        [cutoff_date],
    )?;
    Ok(())
}

pub fn get_edition(conn: &Connection, edition_date: &str) -> rusqlite::Result<Option<EditionDto>> {
    let meta = conn
        .query_row(
            "SELECT generated_at, summary_engine FROM news_edition WHERE edition_date = ?1",
            [edition_date],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .ok();
    let Some((generated_at, summary_engine)) = meta else {
        return Ok(None);
    };
    let mut stmt = conn.prepare(
        "SELECT n.url, n.title, n.summary, n.summary_source, n.source, n.category,
                n.published_at, n.heat, n.headline, n.image, n.video, f.id
         FROM news_item n
         LEFT JOIN news_favorite f ON f.url = n.url
         WHERE n.edition_date = ?1
         ORDER BY n.heat DESC
         LIMIT 300",
    )?;
    let items = stmt
        .query_map([edition_date], |row| {
            Ok(NewsItemDto {
                url: row.get(0)?,
                title: row.get(1)?,
                summary: row.get(2)?,
                summary_source: row.get(3)?,
                source: row.get(4)?,
                category: row.get(5)?,
                published_at: row.get(6)?,
                heat: row.get(7)?,
                headline: row.get::<_, i64>(8)? != 0,
                image: row.get(9)?,
                video: row.get(10)?,
                favorite_id: row.get(11)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Some(EditionDto {
        edition_date: edition_date.to_string(),
        generated_at,
        summary_engine,
        items,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteDto {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub summary: String,
    pub source: String,
    pub category: String,
    pub published_at: Option<String>,
    pub saved_at: String,
    pub tags: Vec<String>,
    pub note: String,
}

pub fn add_favorite(conn: &Connection, url: &str) -> Result<i64, String> {
    let snapshot = conn
        .query_row(
            "SELECT title, summary, source, category, published_at FROM news_item
             WHERE url = ?1 ORDER BY edition_date DESC LIMIT 1",
            [url],
            |row| {
                Ok(json!({
                    "url": url,
                    "title": row.get::<_, String>(0)?,
                    "summary": row.get::<_, String>(1)?,
                    "source": row.get::<_, String>(2)?,
                    "category": row.get::<_, String>(3)?,
                    "published_at": row.get::<_, Option<String>>(4)?,
                }))
            },
        )
        .map_err(|_| "资讯已不在缓存中，无法收藏".to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO news_favorite (url, snapshot_json, saved_at) VALUES (?1, ?2, ?3)",
        params![url, snapshot.to_string(), chrono::Utc::now().to_rfc3339()],
    )
    .map_err(|error| error.to_string())?;
    conn.query_row(
        "SELECT id FROM news_favorite WHERE url = ?1",
        [url],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

pub fn remove_favorite(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM news_favorite WHERE id = ?1", [id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn update_favorite(
    conn: &Connection,
    id: i64,
    tags: &[String],
    note: &str,
) -> Result<(), String> {
    let tags_json = serde_json::to_string(tags).map_err(|error| error.to_string())?;
    conn.execute(
        "UPDATE news_favorite SET tags_json = ?2, note = ?3 WHERE id = ?1",
        params![id, tags_json, note],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn list_favorites(conn: &Connection) -> Result<Vec<FavoriteDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, url, snapshot_json, saved_at, tags_json, note
             FROM news_favorite ORDER BY saved_at DESC",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut favorites = Vec::new();
    for row in rows.flatten() {
        let (id, url, snapshot_json, saved_at, tags_json, note) = row;
        let Some(snapshot) = serde_json::from_str::<serde_json::Value>(&snapshot_json).ok() else {
            continue;
        };
        favorites.push(FavoriteDto {
            id,
            url,
            title: snapshot["title"].as_str().unwrap_or_default().to_string(),
            summary: snapshot["summary"].as_str().unwrap_or_default().to_string(),
            source: snapshot["source"].as_str().unwrap_or_default().to_string(),
            category: snapshot["category"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
            published_at: snapshot["published_at"].as_str().map(str::to_string),
            saved_at,
            tags: serde_json::from_str(&tags_json).unwrap_or_default(),
            note,
        });
    }
    Ok(favorites)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    fn seed(conn: &Connection) {
        conn.execute(
            "INSERT INTO news_edition (edition_date, generated_at, item_count, fetched_at)
             VALUES ('2026-11-01', '2026-11-01T00:00:00Z', 2, '2026-11-01T00:00:00Z')",
            [],
        )
        .unwrap();
        for url in ["https://a.example/1", "https://a.example/2"] {
            conn.execute(
                "INSERT INTO news_item (edition_date, url, title, summary, summary_source, source)
                 VALUES ('2026-11-01', ?1, 't', 's', 'server', 'src')",
                [url],
            )
            .unwrap();
        }
    }

    #[test]
    fn purge_keeps_favorites() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        seed(&conn);
        add_favorite(&conn, "https://a.example/1").unwrap();
        purge_before(&conn, "2026-12-01").unwrap();
        assert!(max_edition(&conn).unwrap().is_none());
        let favorites = list_favorites(&conn).unwrap();
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].url, "https://a.example/1");
    }

    #[test]
    fn favorite_tags_and_note_roundtrip() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        seed(&conn);
        let id = add_favorite(&conn, "https://a.example/2").unwrap();
        update_favorite(&conn, id, &["模型".into(), "工具".into()], "值得细读").unwrap();
        let favorites = list_favorites(&conn).unwrap();
        assert_eq!(favorites[0].tags, vec!["模型", "工具"]);
        assert_eq!(favorites[0].note, "值得细读");
    }
}
