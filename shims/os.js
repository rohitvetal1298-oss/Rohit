// Stand-in for Node's "os", used only by the Telegram library (GramJS).
//
// TelegramBaseClient's constructor builds its InitConnection request with
//   deviceModel:   params.deviceModel   || os.type().toString()
//   systemVersion: params.systemVersion || os.release().toString()
// With "os" mapped to an empty module, os.release was undefined and the client
// threw "TypeError: undefined is not a function" inside the constructor, before
// Telegram was even contacted. These small, side-effect-free answers fix that.
module.exports = {
  type: () => 'Android',
  release: () => '14',
  platform: () => 'android',
  arch: () => 'arm64',
  version: () => 'Android',
  hostname: () => 'localhost',
  homedir: () => '/',
  tmpdir: () => '/tmp',
  endianness: () => 'LE',
  cpus: () => [],
  totalmem: () => 0,
  freemem: () => 0,
  uptime: () => 0,
  loadavg: () => [0, 0, 0],
  networkInterfaces: () => ({}),
  userInfo: () => ({ username: 'user', homedir: '/' }),
  EOL: '\n',
};
