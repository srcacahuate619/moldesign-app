//! Selectores nativos de archivos y carpetas para Molcy y MolChat.
//!
//! Usa `tauri_plugin_dialog` (ya registrado en `lib.rs` y autorizado con `dialog:allow-open`).
//! Cada selector canonicaliza la ruta y valida el tipo antes de devolverla a la interfaz.

use std::path::Path;

fn canonical_existing(path: &Path, expect_dir: bool) -> Result<String, String> {
    let canonical = crate::cases::canonicalize(path)?;
    if expect_dir && !canonical.is_dir() {
        return Err(format!(
            "NOT_A_DIRECTORY: {} no es una carpeta.",
            canonical.display()
        ));
    }
    if !expect_dir && !canonical.is_file() {
        return Err(format!(
            "NOT_A_FILE: {} no es un archivo.",
            canonical.display()
        ));
    }
    Ok(canonical.to_string_lossy().to_string())
}

/// Selector nativo del ejecutable de Blender (`blender.exe` en Windows, `blender` en Linux).
#[tauri::command]
pub async fn molcy_pick_blender_binary(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = std::sync::mpsc::channel();
    #[cfg(windows)]
    let dialog = app.dialog().file().add_filter("Blender", &["exe"]);
    #[cfg(not(windows))]
    let dialog = app.dialog().file();
    dialog.pick_file(move |file| {
        let _ = tx.send(file);
    });
    let picked = tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("IO_ERROR: el selector de archivo falló ({e})."))?
        .map_err(|e| format!("IO_ERROR: el selector de archivo no respondió ({e})."))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(canonical_existing(&path, false)?))
}

/// Selector nativo de la carpeta de extensiones de Blender / Molecular Nodes.
#[tauri::command]
pub async fn molcy_pick_molecular_nodes_dir(
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let picked = tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("IO_ERROR: el selector de carpeta falló ({e})."))?
        .map_err(|e| format!("IO_ERROR: el selector de carpeta no respondió ({e})."))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(canonical_existing(&path, true)?))
}

/// Selector nativo de un modelo local `.gguf` para MolChat / llama-server.
#[tauri::command]
pub async fn molchat_pick_gguf_model(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .add_filter("GGUF", &["gguf"])
        .pick_file(move |file| {
            let _ = tx.send(file);
        });
    let picked = tokio::task::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("IO_ERROR: el selector de archivo falló ({e})."))?
        .map_err(|e| format!("IO_ERROR: el selector de archivo no respondió ({e})."))?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(canonical_existing(&path, false)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn valida_archivo_y_carpeta_correctamente() {
        let base =
            std::env::temp_dir().join(format!("moldesign-pickers-{}", crate::cases::new_id()));
        let dir = base.join("ext");
        fs::create_dir_all(&dir).unwrap();
        let file = base.join("model.gguf");
        fs::write(&file, b"gguf").unwrap();

        assert!(canonical_existing(&dir, true).is_ok());
        assert!(canonical_existing(&dir, false)
            .unwrap_err()
            .starts_with("NOT_A_FILE"));
        assert!(canonical_existing(&file, false).is_ok());
        assert!(canonical_existing(&file, true)
            .unwrap_err()
            .starts_with("NOT_A_DIRECTORY"));

        let _ = fs::remove_dir_all(&base);
    }
}
