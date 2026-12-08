# Design reference

- `Main.dc.html` is the FundFlow design (desktop and phone). Use it as the visual reference only.
- Images in it are referenced as `/_blob/<id>`. They map to these files in `assets/`:
  - cdce955c4ad0a6ae85e1362f8de8d10a → fundflow-logo-light.png
  - 310c06964d7c464f100fae567d492df4 → fundflow-logo-dark.png
  - bbc7828b7032b70eba9e2908722f9925 → coingecko-symbol-64.png
  - 0d463394a6158f9289fe0e52b0a1b33a → fundflow-bg-light.webp
  - 46fd902c151b66feeba506a3fb1a0530 → fundflow-bg-dark.webp
- All other `/_blob/` images are venue and coin logos. In the real app, take them from the CoinGecko API (`image` fields), not from the design.
- The sample numbers in the design are placeholders. The app must use real data only.
