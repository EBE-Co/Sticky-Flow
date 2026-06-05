$ErrorActionPreference = "Stop"
$dest = Join-Path $PSScriptRoot "..\assets\avatars"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

$images = @{
  "profile-header"  = "https://lh3.googleusercontent.com/aida-public/AB6AXuCnvvTbMhZrlIu1vim9-38xNlCyJrjjmSS5bawgu6BAXgdXWqBmwYz7XR7RlJEp3tUmsppa0I_sNlnPin2vs51-G3qbmfTukOJwX_GJUp1Hp2c8k85dVJfQ5nDzXq3Q0buLUONWqNFqzG95jn_oK9BfFA5dRDqWYQpXQVVusplaCeHfyMyT2aHgqaBvyfP8UwqG8KPiUso_wiau7rQkOfCsz_pjTE88zVP_RvsmRs8a6Z5sacznMH2rDj88Fu6iO6R3dvJ1KXGOJtY"
  "assignee-research" = "https://lh3.googleusercontent.com/aida-public/AB6AXuD1cuFebGUDHtxpRAojv-EJZysmdd62KwwV6ZMgElT-i1vMp56NPMHddkmM-0pjrwNvyurkDp0gn4psvgtKpLCVso2yBDEY3L3wwcr9v7nYazMHkhN8RzZY6SrNwA7kd8JxVlzT5JcNldV_VycDzxZTF44oDQKgkpegI_8sG6cPh0NccP87lgSdXIPEHum1vxJV5V1tvzYyAQLq-0WRFs9wlyRG_e7dc9evd7MEm8a138QKCwWN8cciXx5gDv36OLce-XyU0MSR5GA"
  "assignee-design" = "https://lh3.googleusercontent.com/aida-public/AB6AXuBmT43L2SKtWCTgH-93iQ3uAVfo8S1URiPJf1-g_vamJsSZg9TBywlWkW8XaxYZXpX3HgEvWbfw3XSrx_jhpJ2PiLen9sA1zGjnjV2A816H2F-i68vHsq17PvfC4hHxhwW8HaQr8y1P_3EZxl_Eyfcgudc_Z5FUtPODaZyh36E-v09d6KkN8IVovJhHX0plaV69Ran95LWiNYWkjp6wlT91KKQ14xzKZ2iNP942mSIG5kce_lKanbu_xAo-pI6MS8QNshCP3u2-35w"
  "assignee-shadow" = "https://lh3.googleusercontent.com/aida-public/AB6AXuCxIiv-8rwJuBUzOToE5yC5svYbWc1ilOFnMrDUiFHZLDejM4AMzlxe4x0Ppbvw_d42PD0iJmVkuwLSCBhZPZ1Hn3GjZ-8Vpf3jzeNZ6KPLCd6Gj9nwigufjitVKvWqpV83klIusFNQtHTRJUDRCc74q0Lk8OA0VGLB-7ZWj53KeeY-hSuF5SR4Ve4Wy5nyjkiEhrm25wLmsoTt71TpswizHA83y1GQnaCqdjph_qQe1_2F5iqMs4_GXvD4yW7BWwyMqQAs_j7hPf8"
  "assignee-backend" = "https://lh3.googleusercontent.com/aida-public/AB6AXuBrHkxp-OxzBBQRvbu-cmPoldNuAF-TMjnZuPclOCfSFpV6Zon0V6nMUZgChlyUnzr7X4VTbJdC4g67YFJmiLji-ZB4OhKLHyuh_0oAFEwA-rH-27wpsA1ZNvqK9iBluUIA2etIJbErI8JC3l63rQ5PIto832y-eICKqifiuCzsT6lVLVCU77l_-dmlmetzR1z0QXkx72RVeShr8Bkf_D2vSIGoRnPJ3GmClGnx9qiHbJKj2Wi3qH7rbKbz0p-ON5j3Pug-yqIBF0E"
  "assignee-refactor" = "https://lh3.googleusercontent.com/aida-public/AB6AXuAfKwQGP6nHjGbUB6-xpH0UtX3otLEGN7JVi4djO4OVlHU4xQhnOoE2C3CrpepSFf92iWZnBOSJSrjqStNDUM3-W1RtuwPVP31NNKhwlwc6rJZb39YKHdGsn-JsDNK1smkFNiKREpaHp8RktQrKQxgCr7yAfHgvwJDD_R5t9_D7gfoTBXclggDfIIDkZQ8Qd-1U9khjo223HAfuga2cbelztZrjwWlIqzfa6be5Fif6eTy-hPr054ItI97W9a-p42C_7H-rBD2ooOg"
  "assignee-appicon" = "https://lh3.googleusercontent.com/aida-public/AB6AXuBm9fLBGO67JeuxGQd03k3oSdP0qf4yHVuH17SMA9vpBlsPA6lCcU05PkuguyE98N_iHnf0TmiddQqkD6EstRgX_rcPW6AmEw7rkUBtc4jRqwst-8rCFPTtw-YzWLgxIq3nnJuMJaZbXaGe_NfdpLpqazhPY0PH7wC83OoTcOds8CJNibwh1f0SHdy4oQogaZmYTJ68fKPHUZGXIppXiFPG_AQ1LAOzSPGS1M2bB6u5w-kGNoU0XMz91aLcx7TbQJlci1mpFVhMwxM"
}

foreach ($key in $images.Keys) {
  $url = $images[$key]
  $tmp = Join-Path $dest "$key.download"
  Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
  $bytes = [System.IO.File]::ReadAllBytes($tmp)
  $ext = "img"
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8 -and $bytes[2] -eq 0xFF) { $ext = "jpg" }
  elseif ($bytes.Length -ge 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { $ext = "png" }
  elseif ($bytes.Length -ge 12 -and $bytes[8] -eq 0x57 -and $bytes[9] -eq 0x45 -and $bytes[10] -eq 0x42 -and $bytes[11] -eq 0x50) { $ext = "webp" }
  elseif ($bytes.Length -ge 6 -and $bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46) { $ext = "gif" }
  $final = Join-Path $dest "$key.$ext"
  Move-Item -Force $tmp $final
  Write-Output "$key -> $key.$ext ($($bytes.Length) bytes)"
}
