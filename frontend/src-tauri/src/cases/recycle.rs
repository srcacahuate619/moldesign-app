use std::{os::windows::ffi::OsStrExt, path::Path};
use windows::{
    core::PCWSTR,
    Win32::{
        System::Com::{CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED},
        UI::Shell::{
            BHID_Transfer, FOLDERID_RecycleBinFolder, IShellItem, ITransferSource,
            SHCreateItemFromParsingName, SHGetKnownFolderItem, KF_FLAG_DEFAULT,
        },
    },
};

pub(super) fn send(folder: &Path) -> Result<(), String> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }

    let failed =
        |error| format!("IO_ERROR: Windows no pudo enviar la carpeta a la Papelera ({error}).");
    // El Shell acepta rutas de unidad convencionales. La identidad ya se
    // comprobó con la ruta canónica del registro.
    let mut path = folder
        .as_os_str()
        .encode_wide()
        .chain([0])
        .collect::<Vec<_>>();
    let prefix = "\\\\?\\".encode_utf16().collect::<Vec<_>>();
    if path.starts_with(&prefix) && path.get(5) == Some(&(b':' as u16)) {
        path.drain(..prefix.len());
    }
    // RecycleItem es la operación específica de reciclaje. RemoveItem sería
    // otra operación del Shell, para borrado definitivo.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(failed)?;
        let _apartment = Apartment;
        let item: IShellItem =
            SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None::<&IBindCtx>)
                .map_err(failed)?;
        let parent = item.GetParent().map_err(failed)?;
        let transfer: ITransferSource = parent
            .BindToHandler(None::<&IBindCtx>, &BHID_Transfer)
            .map_err(failed)?;
        let bin: IShellItem =
            SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None)
                .map_err(failed)?;
        transfer.RecycleItem(&item, &bin, 0).map_err(failed)?;
    }
    let remains = folder.try_exists().map_err(|error| {
        format!("IO_ERROR: no se pudo comprobar la ubicación original ({error}).")
    })?;
    if remains {
        return Err("IO_ERROR: la carpeta sigue en su ubicación original.".into());
    }
    Ok(())
}
