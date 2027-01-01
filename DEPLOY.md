# Panduan deploy ke VPS

Panduan ini memasang Mini Canvas di VPS Ubuntu 24.04 (atau Debian 12+) di belakang Caddy (HTTPS
otomatis), sehingga bisa dibuka dari browser dan dipanggil dari n8n, Hermes, atau aplikasi lain.

```
Browser / n8n ──HTTPS──▶ Caddy :443 ──▶ Mini Canvas 127.0.0.1:4321 ──▶ claude / codex / agy
Hermes (VPS yang sama) ────────────────▶ 127.0.0.1:4321
```

Di semua contoh, ganti `canvas.example.com` dengan domain Anda.

## 1. Yang disiapkan

- VPS x86_64. Sebagai patokan awal: 2 vCPU, RAM 4 GB, disk 20 GB. Render video dan transkripsi
  berat di CPU; tambah vCPU kalau sering membuat video.
- Domain dengan DNS record `A` ke IP VPS.
- Akun untuk minimal satu agent CLI (Claude Code, Codex, atau Antigravity), atau API key sebuah layanan LLM.

## 2. Paket sistem

Jalankan sebagai user yang punya `sudo`:

```bash
sudo apt update
sudo apt install -y git curl rsync ffmpeg fontconfig fonts-noto-core caddy ufw

# Node.js 24 (minimal yang didukung: 22.23.4)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
node -v && ffmpeg -version | head -1 && fc-match sans-serif
```

Font wajib ada: PNG, PPTX, dan video dirender di server memakai font sistem. Untuk teks Jepang,
Korea, atau Mandarin tambahkan `fonts-noto-cjk`; untuk emoji `fonts-noto-color-emoji`.

Firewall, hanya SSH dan web yang terbuka (kalau SSH Anda tidak di port 22, izinkan port itu dulu):

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
```

Port 4321 **jangan** dibuka. Aplikasi hanya mendengarkan di `127.0.0.1`.

## 3. User khusus dan kode

Agent berjalan dengan hak user ini, jadi jangan pakai `root` atau user yang punya `sudo`.

```bash
sudo adduser --disabled-password --gecos "" canvas
sudo -iu canvas
git clone https://github.com/xfrends/mini-canvas.git
cd mini-canvas
npm ci
npm run build
```

Kalau `npm run build` berhenti dengan `Illegal instruction`, lewati dulu: teruskan sampai langkah 6, lalu
pasang build dari komputer Anda dengan `scripts/deploy.sh` (langkah 11).

Jangan pakai `npm ci --omit=dev`: server MCP canvas dijalankan dengan `tsx`, yang ada di
devDependencies.

## 4. Pasang dan login agent CLI

Masih sebagai user `canvas`. Contoh untuk Claude Code:

```bash
curl -fsSL https://claude.ai/install.sh | bash
~/.local/bin/claude          # ikuti proses login, lalu keluar dengan /exit
~/.local/bin/claude -p "balas: ok"
```

Perintah terakhir harus membalas. Kalau tidak, generate di Mini Canvas juga tidak akan jalan.
Codex dan Antigravity caranya sama: pasang, login sekali, lalu coba.

Tanpa CLI pun bisa: lewati langkah ini, lalu setelah aplikasi berjalan isi API key di **Settings**,
bagian **LLM API** (berbayar per pemakaian).

## 5. Konfigurasi `.env`

```bash
cd ~/mini-canvas
cp .env.example .env
chmod 600 .env
openssl rand -hex 24     # untuk CANVAS_LOGIN_PASSWORD
openssl rand -hex 32     # untuk CANVAS_API_KEY
nano .env
```

Isi:

```ini
CANVAS_LOGIN_USER=admin
CANVAS_LOGIN_PASSWORD=<hasil openssl pertama>
CANVAS_API_KEY=<hasil openssl kedua>
CANVAS_ALLOWED_HOSTS=canvas.example.com
CANVAS_PUBLIC_URL=https://canvas.example.com
```

Siapa pun yang punya password atau API key ini bisa menjalankan agent dengan akun Anda.

Akun ini adalah pemilik Mini Canvas. Untuk mengajak orang lain, jangan bagikan password ini: masuk, buka
**Users** di halaman awal, lalu buat link undangan. Tautannya memakai alamat di `CANVAS_PUBLIC_URL`.
Chat semua user memakai akun agent dan layanan berbayar di server ini.

Opsional: key gratis Pexels atau Unsplash untuk foto stok, diisi di halaman **Settings** setelah aplikasi berjalan.

### Opsional: transkripsi (subtitle dan potong otomatis video mentah)

Pilih salah satu:

- **Lokal, gratis.** Butuh compiler. Model `small` lebih cocok untuk VPS tanpa GPU; tanpa argumen,
  yang dipasang model besar yang lebih akurat tetapi lebih lambat.
  ```bash
  exit                                         # kembali ke user sudo
  sudo apt install -y build-essential
  sudo -iu canvas
  cd ~/mini-canvas && scripts/install-whisper.sh small
  ```
- **Lewat API berbayar.** Isi key-nya di halaman **Settings**, bagian Subtitles (audio klip dikirim ke layanan itu).

### Opsional: voice-over lokal

```bash
scripts/install-piper.sh     # suara Indonesia dan Inggris; butuh 2 CPU dan RAM 2 GB
```

## 6. Jalankan sebagai service

Kembali ke user `sudo` (`exit`), lalu buat `/etc/systemd/system/mini-canvas.service`:

```ini
[Unit]
Description=Mini Canvas
After=network-online.target
Wants=network-online.target

[Service]
User=canvas
WorkingDirectory=/home/canvas/mini-canvas
Environment=HOST=127.0.0.1
Environment=PORT=4321
Environment=PATH=/home/canvas/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node dist/server/entry.mjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` dan `PATH` penting: server mencari `.env`, `mcp.json`, `CLAUDE.md`, dan `data/`
di folder kerjanya, dan mencari perintah `claude` lewat `PATH`.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now mini-canvas
systemctl status mini-canvas --no-pager
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4321/login    # harus 200
```

## 7. HTTPS dengan Caddy

Isi `/etc/caddy/Caddyfile` (kalau Caddy sudah melayani situs lain, tambahkan blok ini saja):

```caddyfile
canvas.example.com {
	reverse_proxy 127.0.0.1:4321 {
		# Chat tanpa "async" menunggu agent sampai selesai.
		transport http {
			response_header_timeout 30m
		}
		# Teruskan jawaban streaming tanpa ditahan.
		flush_interval -1
	}
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Hanya butuh API tanpa UI dari luar? Pakai contoh Caddy yang lebih ketat di
[README](README.md#calling-the-api-from-another-server-n8n-hermes-etc).

Kalau domain lewat proxy Cloudflare (awan oranye), ukuran upload dan lama request dibatasi oleh
Cloudflare. Pakai mode job (`"async": true`) dan DNS only untuk mengunggah video besar.

## 8. Tes

Dari komputer mana pun:

```bash
KEY=<CANVAS_API_KEY>
API=https://canvas.example.com/api/v1

curl -s -H "Authorization: Bearer $KEY" $API/agents      # agent Anda harus "available": true

ID=$(curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"title":"Tes deploy","preset":"ig-feed"}' $API/designs | jq -r .design.id)
curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"message":"Buat satu feed sederhana bertuliskan Halo","async":true}' $API/designs/$ID/chat

# ulangi dengan job.url dari jawaban di atas sampai status bukan "running"
curl -s -H "Authorization: Bearer $KEY" $API/jobs/<job id>
curl -s -H "Authorization: Bearer $KEY" -o hasil.png $API/designs/$ID/slides/1.png
```

Lalu buka `https://canvas.example.com` dan login. Aplikasi Android/iOS ([mobile/README.md](mobile/README.md))
memakai alamat, username, dan password yang sama.

## 9. Sambungkan Hermes dan n8n

**Hermes** (`~/.hermes/config.yaml`):

```yaml
mcp_servers:
  mini_canvas:
    url: http://127.0.0.1:4321/api/v1/mcp
    headers:
      Authorization: "Bearer <CANVAS_API_KEY>"
    timeout: 120
```

Alamat `127.0.0.1` berlaku kalau Hermes berjalan langsung di VPS yang sama. Kalau Hermes ada di
dalam container atau di mesin lain, pakai `https://canvas.example.com/api/v1/mcp`.

**n8n**: node *MCP Client Tool* dengan transport HTTP Streamable ke
`https://canvas.example.com/api/v1/mcp`, atau node *HTTP Request* ke `/api/v1`. Untuk pekerjaan
lama: kirim chat dengan `"async": true`, lalu loop *Wait* 10 detik → `GET {{ $json.job.url }}`.

Hanya satu chat yang bisa berjalan pada satu waktu; yang kedua mendapat `409` dan harus dicoba lagi.
Contoh lengkap ada di halaman **Integrate** di dalam aplikasi.

## 10. Memindahkan desain dari komputer lama (opsional)

Matikan server di komputer lama lebih dulu. Di VPS:

```bash
sudo systemctl stop mini-canvas
sudo mv /home/canvas/mini-canvas/data /home/canvas/data-awal
```

Di komputer lama, dari folder project (`user` = user SSH Anda di VPS):

```bash
rsync -a data/ user@canvas.example.com:mini-canvas-data/
```

Kembali di VPS:

```bash
sudo mv ~/mini-canvas-data /home/canvas/mini-canvas/data
sudo chown -R canvas:canvas /home/canvas/mini-canvas/data
sudo systemctl start mini-canvas
```

Riwayat percakapan agent tidak ikut, karena disimpan oleh CLI di komputer lama. Chat pertama pada
desain lama akan gagal sekali dengan pesan bahwa percakapan tidak bisa dilanjutkan; kirim ulang
pesannya. Isi canvas tetap utuh.

## 11. Perawatan

**Update** dari komputer Anda, di folder project, setelah perubahan ada di `main` dan sudah di-push
(`user` = user SSH Anda di VPS; `sudo`-nya harus tanpa password):

```bash
scripts/deploy.sh user@canvas.example.com
```

Script ini membuat build di komputer Anda, menyalinnya ke VPS, memperbarui kode di sana (`npm ci` hanya
kalau dependensi berubah), lalu me-restart service. Kalau ada chat atau render yang sedang berjalan,
script berhenti tanpa mengubah apa pun. Kalau versi baru tidak menjawab, versi sebelumnya dipasang lagi.
Build sebelumnya disimpan di `dist.previous`.

Tanpa script, langsung di VPS (tunggu sampai tidak ada chat atau render yang berjalan; restart
menghentikannya). Ini hanya bisa kalau CPU VPS sanggup menjalankan build, lihat langkah 12:

```bash
sudo -iu canvas bash -c 'cd ~/mini-canvas && git pull --ff-only && npm ci && npm run build' \
  && sudo systemctl restart mini-canvas
```

**Backup**: cukup folder `data/` dan `.env`. Keduanya berisi rahasia, jadi simpan di tempat yang aman.

```bash
sudo tar -czf ~/mini-canvas-$(date +%F).tar.gz -C /home/canvas/mini-canvas data .env
sudo chmod 600 ~/mini-canvas-$(date +%F).tar.gz
```

**Log**: `journalctl -u mini-canvas -f`. Pantau juga disk (`du -sh /home/canvas/mini-canvas/data`),
karena klip yang diunggah disimpan di sana.

## 12. Kalau ada masalah

| Gejala | Penyebab dan solusi |
| --- | --- |
| `403 Forbidden: local access only` | Domain belum ada di `CANVAS_ALLOWED_HOSTS`, atau server belum di-restart |
| `403` yang menyebut `CANVAS_LOGIN_USER` | Login belum diisi; UI di domain hanya terbuka kalau login aktif |
| `401` dari API | API key salah |
| `409` | Agent masih bekerja, atau video lain sedang dirender |
| `502` dari Caddy | Service mati; lihat `journalctl -u mini-canvas` |
| Agent `"available": false` | `claude` tidak ada di `PATH` service (langkah 6) |
| Chat gagal soal login atau autentikasi | Login ulang CLI sebagai user `canvas` (langkah 4) |
| Agent menjawab tetapi canvas tidak berubah | Dependensi dev tidak terpasang; jalankan `npm ci` tanpa `--omit=dev` |
| Teks di PNG atau video hilang atau berupa kotak | Font belum terpasang (langkah 2), lalu restart |
| `501` saat render video | `ffmpeg` belum terpasang |
| Build berhenti dengan `Killed` | RAM kurang; tambahkan swap 2 GB |
| Build berhenti dengan `Illegal instruction` | CPU virtual VPS tidak punya instruksi yang dibutuhkan compiler Astro (misalnya "Common KVM processor"). Build di komputer Anda dengan `scripts/deploy.sh` (langkah 11), atau minta penyedia VPS memakai tipe CPU `host` |
| Job `404` | Server sempat restart; status job hanya ada di memori |
