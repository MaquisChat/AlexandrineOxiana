"""AlexandrineOxiana media worker."""
import os

# FR-872: keep first; onnxruntime reports usage to an outside host unless this is set before its first import.
# FR-875/FR-876: HF_HUB_OFFLINE stops the speech library's hub downloads, HF_HUB_DISABLE_TELEMETRY its usage requests,
# DENO_NO_UPDATE_CHECK the video downloader's helper program's update check. Every other spelling is removed first.
for _k in [k for k in os.environ if k.upper() in ("ORT_DISABLE_TELEMETRY", "HF_HUB_OFFLINE", "HF_HUB_DISABLE_TELEMETRY",
                                                  "DENO_NO_UPDATE_CHECK")]:
    del os.environ[_k]
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["DENO_NO_UPDATE_CHECK"] = "1"
