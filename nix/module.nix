{ config, lib, ... }:

let
  cfg = config.services.habit;
  hosted = cfg.storagePeer.hosted.enable;
  reuse = cfg.storagePeer.hosted.useExistingProfile;
  socket = "/run/habit-peer/storage.sock";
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

    storagePeer.enable = lib.mkEnableOption "a sync-only Habit storage peer";
    storagePeer.hosted.enable = lib.mkEnableOption "the site's storage peer API";
    storagePeer.hosted.useExistingProfile = lib.mkEnableOption "hosting the paired standalone profile in place, with enrollment disabled";
  };

  config = lib.mkMerge [
    (lib.mkIf hosted {
      assertions = [
        {
          assertion = cfg.enable && cfg.storagePeer.enable && (reuse || cfg.origin != null);
          message = "Habit hosted storage requires both services and either an existing profile or an HTTPS origin.";
        }
      ];
    })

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
        }
        // lib.optionalAttrs hosted {
          HABIT_STORAGE_SOCKET = socket;
        };

        serviceConfig =
          hardening
          // {
            ExecStart = lib.getExe cfg.package;
            DynamicUser = true;
            StateDirectory = "habit";
            WorkingDirectory = "/var/lib/habit";
          }
          // lib.optionalAttrs hosted { SupplementaryGroups = [ "habit-peer" ]; }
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
        unitConfig.ConditionPathExists =
          if hosted && !reuse then "!/var/lib/habit-peer/profile.blob" else "/var/lib/habit-peer/profile.blob";
        serviceConfig = hardening // {
          User = "habit-peer";
          Group = "habit-peer";
          StateDirectory = "habit-peer";
          WorkingDirectory = "/var/lib/habit-peer";
          ExecStart =
            if hosted && reuse then
              "${cfg.package}/bin/habit --dir /var/lib/habit-peer storage-host --socket ${socket}"
            else if hosted then
              "${cfg.package}/bin/habit --dir /var/lib/habit-peer/hosted storage-host --server ${toString cfg.origin} --socket ${socket}"
            else
              "${cfg.package}/bin/habit --dir /var/lib/habit-peer serve";
        } // lib.optionalAttrs hosted {
          RuntimeDirectory = "habit-peer";
          RuntimeDirectoryMode = "0750";
        };
      };
    })
  ];
}
