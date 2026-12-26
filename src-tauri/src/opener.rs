use tauri::{Url, async_runtime::spawn_blocking};

type Result<T> = std::result::Result<T, &'static str>;

#[tauri::command]
pub async fn open_url(url: String) -> Result<()> {
    open(web_url(&url)?).await
}

pub async fn open(target: String) -> Result<()> {
    spawn_blocking(move || launch(&target))
        .await
        .map_err(|_| "open_failed")?
}

fn web_url(url: &str) -> Result<String> {
    Url::parse(url)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .map(String::from)
        .ok_or("url_refused")
}

fn launch(target: &str) -> Result<()> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPDIR").is_some() {
        return appimage::launch(target);
    }
    tauri_plugin_opener::open_url(target, None::<&str>).map_err(|_| "open_failed")
}

#[cfg(target_os = "linux")]
mod appimage {
    use std::{
        env,
        ffi::OsString,
        io::ErrorKind,
        os::unix::process::CommandExt,
        path::{Path, PathBuf},
        process::{Command, Stdio},
        sync::mpsc,
        thread,
        time::Duration,
    };

    const LAUNCHER_TIMEOUT: Duration = Duration::from_secs(2);

    const APPIMAGE_VARS: &[&str] = &["APPIMAGE", "ARGV0", "OWD", "GTK_THEME"];

    pub fn launch(target: &str) -> super::Result<()> {
        let home = env::home_dir()
            .filter(|home| home.is_dir())
            .unwrap_or_else(|| "/".into());
        let mut child = Command::new("xdg-open")
            .arg(target)
            .env_clear()
            .envs(host_env(env::vars_os().collect()))
            .current_dir(home)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound => "open_no_launcher",
                _ => "open_failed",
            })?;
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let _ = sender.send(child.wait());
        });
        match receiver.recv_timeout(LAUNCHER_TIMEOUT) {
            Ok(Ok(status)) if !status.success() => Err(match status.code() {
                Some(3) => "open_failed_3",
                Some(4) => "open_failed_4",
                _ => "open_failed",
            }),
            _ => Ok(()),
        }
    }

    fn host_env(vars: Vec<(OsString, OsString)>) -> Vec<(OsString, OsString)> {
        let Some(appdir) = vars
            .iter()
            .find(|(key, _)| key == "APPDIR")
            .map(|(_, value)| PathBuf::from(value))
            .filter(|appdir| appdir.is_absolute())
        else {
            return vars;
        };
        vars.into_iter()
            .filter(|(key, _)| !APPIMAGE_VARS.iter().any(|name| key == name))
            .filter_map(|(key, value)| {
                if !env::split_paths(&value).any(|path| is_bundled(&path, &appdir)) {
                    return Some((key, value));
                }
                let kept: Vec<_> = env::split_paths(&value)
                    .filter(|path| !path.as_os_str().is_empty() && !is_bundled(path, &appdir))
                    .collect();
                if kept.is_empty() {
                    return None;
                }
                Some((key, env::join_paths(kept).ok()?))
            })
            .collect()
    }

    fn is_bundled(path: &Path, appdir: &Path) -> bool {
        path.starts_with(appdir)
            || path
                .components()
                .any(|part| part.as_os_str().as_encoded_bytes().starts_with(b".mount_"))
    }

    #[cfg(test)]
    mod tests {
        use super::host_env;

        fn cleaned(vars: &[(&str, &str)]) -> Vec<(String, String)> {
            host_env(
                vars.iter()
                    .map(|(key, value)| (key.into(), value.into()))
                    .collect(),
            )
            .into_iter()
            .map(|(key, value)| (key.into_string().unwrap(), value.into_string().unwrap()))
            .collect()
        }

        fn owned(vars: &[(&str, &str)]) -> Vec<(String, String)> {
            vars.iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect()
        }

        #[test]
        fn retire_les_chemins_de_l_appimage() {
            assert_eq!(
                cleaned(&[
                    ("APPDIR", "/tmp/.mount_PierNEW"),
                    ("APPIMAGE", "/home/eleve/Pieride.AppImage"),
                    ("GTK_THEME", "Adwaita:dark"),
                    ("PYTHONHOME", "/tmp/.mount_PierNEW/usr/"),
                    ("GTK_PATH", "/tmp/.mount_PierNEW//usr/lib/gtk-3.0"),
                    (
                        "LD_LIBRARY_PATH",
                        "/tmp/.mount_PierNEW/usr/lib/:/tmp/.mount_PierNEW/lib/:",
                    ),
                    (
                        "PATH",
                        "/tmp/.mount_PierNEW/usr/bin/:/usr/local/bin:/usr/bin"
                    ),
                    ("LANG", "fr_FR.UTF-8"),
                ]),
                owned(&[("PATH", "/usr/local/bin:/usr/bin"), ("LANG", "fr_FR.UTF-8"),])
            );
        }

        #[test]
        fn retire_les_chemins_d_avant_un_redemarrage() {
            assert_eq!(
                cleaned(&[
                    ("APPDIR", "/tmp/.mount_PierNEW"),
                    (
                        "LD_LIBRARY_PATH",
                        "/tmp/.mount_PierNEW/usr/lib:/tmp/.mount_PierOLD/usr/lib:/opt/lib",
                    ),
                    ("QT_PLUGIN_PATH", "/tmp/.mount_PierOLD/usr/lib/qt5/plugins"),
                ]),
                owned(&[("LD_LIBRARY_PATH", "/opt/lib")])
            );
        }

        #[test]
        fn retire_les_chemins_d_une_appimage_extraite() {
            assert_eq!(
                cleaned(&[
                    ("APPDIR", "/home/eleve/squashfs-root"),
                    (
                        "XDG_DATA_DIRS",
                        "/home/eleve/squashfs-root/usr/share:/home/eleve/squashfs-root-2:/usr/share",
                    ),
                ]),
                owned(&[("XDG_DATA_DIRS", "/home/eleve/squashfs-root-2:/usr/share")])
            );
        }

        #[test]
        fn ne_change_rien_hors_de_l_appimage() {
            let vars = [
                ("GTK_THEME", "Adwaita:dark"),
                ("LD_LIBRARY_PATH", "/opt/lib::/usr/lib"),
                ("APPDIR", ""),
            ];
            assert_eq!(cleaned(&vars), owned(&vars));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::web_url;

    #[test]
    fn n_ouvre_que_des_sites() {
        for url in [
            "https://github.com/PierideApp/Pieride",
            "http://exemple.fr/cours.pdf?page=2",
        ] {
            assert_eq!(web_url(url).as_deref(), Ok(url));
        }
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ssh://exemple.fr",
            "/etc/passwd",
            "--help",
            "",
        ] {
            assert_eq!(web_url(url), Err("url_refused"), "{url}");
        }
    }
}
