# Adding a second node

After the node has joined the cluster:

1. Set `REPLICAS = 2` in `lib/cluster.ts`, merge, and apply `platform`, then `apps`. This gives Home Assistant's database a second instance and makes new Longhorn volumes keep two replicas.
2. Raise the replica count of existing volumes, which the new default does not touch. For Home Assistant:

   ```bash
   ns=home-automation-f1cb36cc
   pvc=$(kubectl -n $ns get deploy -o jsonpath='{.items[*].spec.template.spec.volumes[?(@.name=="data")].persistentVolumeClaim.claimName}' | tr ' ' '\n' | grep home-assistant)
   volume=$(kubectl -n $ns get pvc $pvc -o jsonpath='{.spec.volumeName}')
   kubectl -n longhorn-system patch volumes.longhorn.io $volume --type merge -p '{"spec":{"numberOfReplicas":2}}'
   ```

3. Repeat step 2 for any other app that should be able to move. Leave `longhorn-single` volumes alone: their data replicates itself.

Apps then move for a planned drain, or when the new node fails. Losing the only control-plane node still stops everything.
