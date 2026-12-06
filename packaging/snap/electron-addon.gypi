{
  'target_defaults': {
    # Ubuntu's node-gyp adds links to the distro Node/libuv shared libraries.
    # Electron supplies these symbols itself; loading libnode109 into Electron
    # would bind the addon to the wrong runtime.
    'libraries!': ['-lnode', '-luv'],
  },
}
