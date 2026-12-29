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
      nixosModules.default = import ./nix/module.nix;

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
          evaluate =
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
            }).config.systemd.services;
          enabled = (evaluate {
            enable = true;
            package = pkgs.hello;
            port = 54321;
            environmentFile = "/run/secrets/habit";
          }).habit;
        in
        {
          module =
            assert !(evaluate { } ? habit);
            assert enabled.environment.HOST == "127.0.0.1";
            assert enabled.environment.PORT == "54321";
            assert enabled.serviceConfig.ExecStart == "${pkgs.hello}/bin/hello";
            assert enabled.serviceConfig.EnvironmentFile == "/run/secrets/habit";
            assert enabled.serviceConfig.StateDirectory == "habit";
            pkgs.runCommand "habit-module-check" { } "touch $out";
        }
      );
    };
}
