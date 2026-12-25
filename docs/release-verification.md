# Verifying a release

The [build workflow](../.github/workflows/plugin-provenance.yml) runs checks on review branches and numeric version tags. A review build cannot produce a release attestation. The tag must match the version in `manifest.json`, with no leading `v`.

For a new release, wait for both jobs to pass on the tag in the official repository. Download the `ulixes-plugin` artifact from that run and extract it into an empty directory. Attach the three extracted files individually to the matching GitHub release. The workflow does not publish a release or edit an existing one.

From that directory, use the [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify) to check each file before publishing. Replace the example tag with the release version. Repeat on the files downloaded from the release.

```sh
tag=1.6.6
for file in main.js styles.css manifest.json; do
  gh attestation verify "$file" --repo designservice/ulixes \
    --signer-workflow designservice/ulixes/.github/workflows/plugin-provenance.yml \
    --source-ref "refs/tags/$tag" || exit 1
done
```

A mismatch means the file or its origin needs investigation. Rebuilding locally or editing a file can change the bytes. Releases made before this workflow may have no attestation.
