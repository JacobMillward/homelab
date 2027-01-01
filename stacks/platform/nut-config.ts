export function buildNutConfig({ primaryPassword, monitorPassword }: { primaryPassword: string; monitorPassword: string }) {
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

[secondary]
  password = "${monitorPassword}"
  upsmon secondary
`,
    "upsmon.conf": `MONITOR cyberpower@localhost 1 primary "${primaryPassword}" primary
RUN_AS_USER nut
SHUTDOWNCMD "/bin/true"
`,
  };
}
