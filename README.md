# IOL Stock Scanner

Phone-camera barcode scanner for IOL stock audits at customer sites.

- Scans the front-label UDI DataMatrix (GS1): serial (21), expiry (17), LOT (10); power = last 4 digits of LOT / 100
- Continuous scanning with beep/vibration, duplicate alert, expired / ≤6-month expiry flags
- Saves on the phone after every scan, works offline (service worker)
- Excel export: Audit (S.No + "Serial, Power, Expiry"), Details, Power Summary

Open https://yuvarajmayavan.github.io/iol-scanner/ in Chrome on Android → ⋮ → Add to Home screen.
