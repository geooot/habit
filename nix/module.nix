{ config, lib, ... }:

let
  cfg = config.services.habit;
  hardening = {
    Restart = "on-failure";
    RestartSec = 5;
    StateDirectoryMode = "0700";
    UMask = "0077";
    NoNewPrivileges = true;
    PrivateTmp = true;
    ProtectHome = true;
    ProtectSystem = "strict";
  };
in
{
  options.services.habit = {
    enable = lib.mkEnableOption "the Habit web and signaling server";

    package = lib.mkOption {
      type = lib.types.package;
      defaultText = "The default package supplied by the Habit flake.";
      description = "Package providing the server as its main executable and bin/habit for the optional storage peer.";
    };

    origin = lib.mkOption {
      type = lib.types.nullOr (lib.types.strMatching "https://[a-z0-9.-]+(:[0-9]+)?");
      default = null;
      example = "https://habit.example";
      description = "Exact HTTPS origin used for browser signaling behind a reverse proxy. Defaults to the local HTTP origin.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 8787;
      description = "Loopback port for the Habit HTTP server.";
    };

    environmentFile = lib.mkOption {
      type = lib.types.nullOr (lib.types.strMatching "/.*");
      default = null;
      description = "Absolute runtime path to a systemd environment file for the Habit server.";
    };

    storagePeer.enable = lib.mkEnableOption "an independently paired Habit storage peer";
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.enable {
      systemd.services.habit = {
        description = "Habit web and signaling server";
        wantedBy = [ "multi-user.target" ];
        after = [ "network.target" ];

        environment = {
          HOST = "127.0.0.1";
          PORT = toString cfg.port;
        }
        // lib.optionalAttrs (cfg.origin != null) {
          ORIGIN = cfg.origin;
        };

        serviceConfig =
          hardening
          // {
            ExecStart = lib.getExe cfg.package;
            DynamicUser = true;
            StateDirectory = "habit";
            WorkingDirectory = "/var/lib/habit";
          }
          // lib.optionalAttrs (cfg.environmentFile != null) {
            EnvironmentFile = cfg.environmentFile;
          };
      };
    })

    (lib.mkIf cfg.storagePeer.enable {
      environment.systemPackages = [ cfg.package ];
      users.groups.habit-peer = { };
      users.users.habit-peer = {
        isSystemUser = true;
        group = "habit-peer";
        home = "/var/lib/habit-peer";
        homeMode = "0700";
        createHome = true;
      };
      systemd.services.habit-peer = {
        description = "Habit storage peer";
        wantedBy = [ "multi-user.target" ];
        after = [ "network-online.target" ] ++ lib.optional cfg.enable "habit.service";
        wants = [ "network-online.target" ];
        unitConfig.ConditionPathExists = "/var/lib/habit-peer/profile.blob";
        serviceConfig = hardening // {
          User = "habit-peer";
          Group = "habit-peer";
          StateDirectory = "habit-peer";
          WorkingDirectory = "/var/lib/habit-peer";
          ExecStart = "${cfg.package}/bin/habit --dir /var/lib/habit-peer serve";
        };
      };
    })
  ];
}
