class AgentLauncher < Formula
  desc "Launch project terminal workspaces"
  homepage "https://github.com/yungyu16/agent-launcher"
  # 历史归档保留发布时的文件名与 SHA；后续版本由发布脚本更新 URL。
  url "https://github.com/yungyu16/agent-launcher/releases/download/v0.1.6/iterm2-launcher-0.1.6.tar.gz"
  sha256 "cfd28bf58c976b5d80b6866927a5ceca98d895ae61550815275b236bdfe49384"
  license "MIT"

  depends_on :macos

  def install
    libexec.install "dist", "scripts", "node_modules", "package.json"
    (bin/"alaunch").write <<~SH
      #!/bin/sh
      command -v node >/dev/null 2>&1 || { echo "Node.js 24 is required on PATH (nvm or mise supported)." >&2; exit 1; }
      exec node "#{libexec}/dist/src/bin.js" "$@"
    SH
    pkgshare.install "examples/config.toml"
  end

  def caveats
    <<~EOS
      Requires Node.js 24 on PATH. Available backends and configuration follow the installed release.
      See the repository README for configuration and source usage.
      Example config for the installed release: #{pkgshare}/config.toml
      Installation does not change user configuration or shell startup files.
    EOS
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/alaunch --version").strip
    assert_match "--help", shell_output("#{bin}/alaunch --help")
  end
end
