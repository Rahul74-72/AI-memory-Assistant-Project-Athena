# Local data directory configuration

`app/settings.py` reads `ATHENA_DATA_DIR` when the application is imported. If unset, Athena uses the repository's `data/` directory. The configured path is resolved to an absolute path; relative values resolve against the process working directory.

Set this variable before starting Athena. Changing it after imports does not move the open database or migrate existing files. Moving to an empty directory selects a different data location; it does not copy previous memories.

For a deliberate move, stop the server, make a verified backup using the documented backup workflow, and restore into the intended location before restarting. Preserve the original until the restored installation is checked. Avoid sharing one live data directory between independently running installations.

Keep external data directories private and include them in your backup plan. The repository's `/data/` ignore rule only covers that repository location; it does not protect arbitrary folders selected through the environment.
