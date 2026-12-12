# Frame development

Before changing the interface, check the relevant components on the live Supply UI website and read their documentation.

Before packaging a release, add the new version and user-facing changes to `changelog.json`. Frame displays these notes in Check Update, and the release workflow uses the same entries on GitHub.

After validating a requested change, commit and push it to the Frame GitHub repository through `origin`. The `upstream` remote tracks AnimRef.

After each app change, open the validated local build for the user to review. Show the changed feature when practical and leave existing boards untouched.

Publish a new release only when the user explicitly asks to release it. For routine changes, keep the release version unchanged and push the validated code without a release tag. When the user requests a release, collect the pending changes for the changelog, bump the version, and push the version tag to trigger the GitHub release workflow.
