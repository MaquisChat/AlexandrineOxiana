"""AlexandrineOxiana media worker."""
import os

# FR-872: keep first; onnxruntime reports usage to an outside host unless this is set before its first import.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
