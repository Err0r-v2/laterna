#!/bin/sh
# Prépare l'app Samsung : tizen/build/Laterna.wgt. Une télé refuse un paquet non signé : donner le nom de
# son profil de certificat Tizen Studio pour le signer, et l'adresse de la télé pour l'installer.
#   tizen/build.sh [profil] [adresse-de-la-tv]
set -e
cd "$(dirname "$0")"
rm -rf build && mkdir -p build/app/tv
cp config.xml index.html main.js build/app/
cp ../public/icon-512.png build/app/icon.png
# Le même habillage que l'interface TV, copié et jamais réécrit.
cp ../public/tv/style.css ../public/tv/outfit-*.woff2 ../public/tv/salle.webp ../public/tv/OFL-Outfit.txt build/app/tv/
cp ../public/icon.svg build/app/tv/icon.svg
(cd build/app && zip -qrX ../Laterna.wgt .)
if [ -z "$1" ]; then echo "tizen/build/Laterna.wgt (non signé)"; exit 0; fi
tizen package -t wgt -s "$1" -- build/Laterna.wgt
if [ -n "$2" ]; then sdb connect "$2" && tizen install -n Laterna.wgt -s "$2:26101" -- build; fi
