#!/bin/bash

echo "Restoring home directory..."

sudo mount /dev/sdX /mnt/backup
rsync -a /mnt/backup/home /home

echo "Restore complete"
