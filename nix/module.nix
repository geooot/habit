{ config, lib, ... }:

let
  cfg = config.services.habit;
in
{
  options.services.habit = {
    enable = lib.mkEnableOption "the Habit web and API server";

    package = lib.mkOption {
      type = lib.types.package;
      description = "Habit server package with its executable identified by meta.mainProgram.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 8787;
      description = "Loopback port for the Habit HTTP server.";
    };

    environmentFile = lib.mkOption {
      type = lib.types.nullOr (lib.types.strMatching "/.*");
      default = null;
      description = "Absolute runtime path to a systemd environment file for server secrets.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.services.habit = {
      description = "Habit web and API server";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];

      environment = {
        HOST = "127.0.0.1";
        PORT = toString cfg.port;
      };

      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        Restart = "on-failure";
        RestartSec = 5;
        DynamicUser = true;
        StateDirectory = "habit";
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/habit";
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectHome = true;
        ProtectSystem = "strict";
      } // lib.optionalAttrs (cfg.environmentFile != null) {
        EnvironmentFile = cfg.environmentFile;
      };
    };
  };
}
