{
  description = "Habit development environment and NixOS service";

  inputs.nixpkgs.url = "github:nixos/nixpkgs/nixos-26.11";

  outputs =
    { self, nixpkgs }:
    let
      forLinux = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
      ];
    in
    {
      packages = forLinux (system: {
        default = nixpkgs.legacyPackages.${system}.callPackage ./nix/package.nix { };
      });

      nixosModules.default = { pkgs, lib, ... }: {
        imports = [ ./nix/module.nix ];
        services.habit.package = lib.mkDefault self.packages.${pkgs.stdenv.hostPlatform.system}.default;
      };

      devShells = forLinux (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [
              pkgs.nodejs
              pkgs.pnpm
            ];
          };
        }
      );

      checks = forLinux (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          configuration =
            settings:
            (nixpkgs.lib.nixosSystem {
              inherit system;
              modules = [
                self.nixosModules.default
                {
                  system.stateVersion = "26.11";
                  services.habit = settings;
                }
              ];
            }).config;
          evaluate = settings: (configuration settings).systemd.services;
          invalid = configuration {
            enable = true;
            storagePeer.enable = true;
            storagePeer.hosted.enable = true;
          };
          services = evaluate {
            enable = true;
            port = 54321;
            origin = "https://habit.example";
            environmentFile = "/run/secrets/habit";
            storagePeer.enable = true;
          };
          enabled = services.habit;
          existing = evaluate {
            enable = true;
            storagePeer.enable = true;
            storagePeer.hosted.enable = true;
            storagePeer.hosted.useExistingProfile = true;
          };
          hosted = evaluate {
            enable = true;
            origin = "https://habit.example";
            storagePeer.enable = true;
            storagePeer.hosted.enable = true;
          };
          peer = services.habit-peer;
        in
        {
          package = self.packages.${system}.default;
          module =
            assert !(evaluate { } ? habit);
            assert !(evaluate { } ? habit-peer);
            assert !(enabled.environment ? HABIT_STORAGE_SOCKET);
            assert !(existing.habit.environment ? ORIGIN);
            assert existing.habit-peer.unitConfig.ConditionPathExists == "/var/lib/habit-peer/profile.blob";
            assert nixpkgs.lib.hasSuffix
              "--dir /var/lib/habit-peer storage-host --socket /run/habit-peer/storage.sock"
              existing.habit-peer.serviceConfig.ExecStart;
            assert builtins.any (
              check: !check.assertion && nixpkgs.lib.hasPrefix "Habit hosted storage" check.message
            ) invalid.assertions;
            assert hosted.habit.environment.HABIT_STORAGE_SOCKET == "/run/habit-peer/storage.sock";
            assert hosted.habit.serviceConfig.SupplementaryGroups == [ "habit-peer" ];
            assert hosted.habit-peer.serviceConfig.RuntimeDirectoryMode == "0750";
            assert hosted.habit-peer.unitConfig.ConditionPathExists == "!/var/lib/habit-peer/profile.blob";
            assert nixpkgs.lib.hasSuffix
              "storage-host --server https://habit.example --socket /run/habit-peer/storage.sock"
              hosted.habit-peer.serviceConfig.ExecStart;
            assert enabled.environment.HOST == "127.0.0.1";
            assert enabled.environment.PORT == "54321";
            assert enabled.environment.ORIGIN == "https://habit.example";
            assert enabled.serviceConfig.ExecStart == "${self.packages.${system}.default}/bin/habit-server";
            assert enabled.serviceConfig.EnvironmentFile == "/run/secrets/habit";
            assert enabled.serviceConfig.StateDirectory == "habit";
            assert peer.serviceConfig.User == "habit-peer";
            assert peer.serviceConfig.StateDirectory == "habit-peer";
            assert
              peer.serviceConfig.ExecStart
              == "${self.packages.${system}.default}/bin/habit --dir /var/lib/habit-peer serve";
            pkgs.runCommand "habit-module-check" { } "touch $out";
        }
      );
    };
}
