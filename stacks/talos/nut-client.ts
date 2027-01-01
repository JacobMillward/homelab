export function buildNutClientPatch({ server, password }: { server: string; password: string }) {
  return `apiVersion: v1alpha1
kind: ExtensionServiceConfig
name: nut-client
configFiles:
  - content: |
      MONITOR cyberpower@${server} 1 secondary "${password}" secondary
      SHUTDOWNCMD "/sbin/poweroff"
      DEADTIME 90
    mountPath: /usr/local/etc/nut/upsmon.conf
`;
}
