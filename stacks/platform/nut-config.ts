export function buildNutConfig({ primaryPassword }: { primaryPassword: string }) {
  return {
    "ups.conf": `[cyberpower]
  driver = usbhid-ups
  port = auto
  vendorid = 0764
  productid = 0601
  ignorelb
  override.battery.runtime.low = 300
  offdelay = 180
  ondelay = 240
`,
    "upsd.users": `[primary]
  password = "${primaryPassword}"
  upsmon primary
  instcmds = shutdown.return
`,
    "upsmon.conf": `MONITOR cyberpower@localhost 1 primary "${primaryPassword}" primary
RUN_AS_USER nut
SHUTDOWNCMD "/bin/true"
`,
  };
}
