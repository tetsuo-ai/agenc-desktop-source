"""The Hermes console entry point with the release's locked Python packages."""
import sys
sys.path[:0] = ["/agent/hermes/src", "/agent/hermes/lib"]
from hermes_cli.main import main
sys.exit(main())
