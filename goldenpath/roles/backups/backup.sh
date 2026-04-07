# roles/backups/files/backup.sh
#!/bin/bash
rsync -a --delete /home /mnt/backup
