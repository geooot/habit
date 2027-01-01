{
  lib,
  stdenvNoCC,
  nodejs,
  pnpm,
  pnpmConfigHook,
  fetchPnpmDeps,
  makeWrapper,
}:

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "habit";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../apps
      ../packages
      ../package.json
      ../pnpm-lock.yaml
      ../pnpm-workspace.yaml
      ../prototypes/p2p/package.json
      ../tsconfig.base.json
    ];
  };

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    makeWrapper
  ];

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname src;
    fetcherVersion = 5;
    hash = "sha256-y/VRU79DlONMfhmbGxkqjQUH9axU0PoyuAybcsNLbVI=";
  };

  buildPhase = ''
    runHook preBuild
    pnpm --filter @habit/server... --filter @habit/web... --filter @habit/cli... run build
    runHook postBuild
  '';

  doCheck = true;
  checkPhase = ''
    runHook preCheck
    pnpm --filter @habit/server test
    runHook postCheck
  '';

  installPhase = ''
    runHook preInstall
    # Install just the runtime workspace from the frozen lock. The pnpm
    # legacy deploy path would resolve registry metadata even when offline.
    runtime="$out/lib/habit"
    mkdir -p "$out/bin" "$runtime/apps/web"
    cp -r apps/web/dist "$runtime/apps/web/"
    cp package.json pnpm-{lock,workspace}.yaml "$runtime/"
    for package in apps/server apps/cli packages/client packages/domain packages/telemetry; do
      mkdir -p "$runtime/$package"
      cp -r "$package"/{package.json,dist} "$runtime/$package/"
    done
    cp --parents apps/web/package.json prototypes/p2p/package.json "$runtime"
    (cd "$runtime" && pnpm --filter @habit/server... --filter @habit/cli... install \
      --offline --frozen-lockfile --ignore-scripts --prod)
    rm -r "$runtime/prototypes" "$runtime/apps/web/package.json"
    rm "$runtime"/pnpm-{lock,workspace}.yaml
    makeWrapper ${nodejs}/bin/node "$out/bin/habit-server" \
      --add-flags "$runtime/apps/server/dist/main.js"
    makeWrapper ${nodejs}/bin/node "$out/bin/habit" \
      --add-flags "$runtime/apps/cli/dist/main.js"
    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    "$out/bin/habit" --help | grep -q 'pair --server'
    node --input-type=module -e "
      import { listen } from '$out/lib/habit/apps/server/dist/server.js'
      const server = await listen()
      try {
        for (const path of ['/', '/sw.js', '/manifest.webmanifest', '/llms.txt']) {
          const response = await fetch(server.url + path)
          if (!response.ok) throw new Error('Missing PWA asset ' + path)
        }
      } finally {
        await server.close()
      }
    "
    runHook postInstallCheck
  '';

  meta = {
    description = "Habit web app, WebSocket pairing and HTTPS mailbox server and command line client";
    mainProgram = "habit-server";
    platforms = lib.platforms.linux;
  };
})
