// Tests: mp sample.

using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Xunit;

namespace NimbleFox.Multiplayer.Tests
{
    public class MpSampleTests
    {
        [Fact(DisplayName = "The Friends' invite sample compiles against Unity's engine with the package's runtime, warning-free in its own files")]
        public void SampleCompiles()
        {
            var project = Path.Combine(Oracles.ProtocolDir, "..", "packages", "csharp", "tests-mp", "sample", "SampleCompile.csproj");
            var sample = Path.Combine(Oracles.ProtocolDir, "..", UnityPackage, "Samples~", "FriendsInvite", "FriendsInvite.cs");
            Assert.True(File.Exists(sample), "Samples~/FriendsInvite/FriendsInvite.cs");
            var managed = Environment.GetEnvironmentVariable("UNITY_MANAGED");
            if (string.IsNullOrEmpty(managed) || !Directory.Exists(managed)) return; // no Unity install here: nothing to compile against
            var dotnet = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet";
            var psi = new ProcessStartInfo(dotnet, $"build \"{project}\" -nologo -v q -clp:NoSummary")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using var p = Process.Start(psi);
            var output = p.StandardOutput.ReadToEndAsync();
            var errors = p.StandardError.ReadToEndAsync();
            Assert.True(p.WaitForExit(300_000), "dotnet build finished within 300 s");
            var text = Done.Read(output) + Done.Read(errors);
            Assert.True(p.ExitCode == 0, "the sample compiles:\n" + text);
            var sampleWarnings = text.Split('\n').Where(l => l.Contains("Samples~") && l.Contains("warning")).Distinct().ToList();
            Assert.True(sampleWarnings.Count == 0, "no warning in the sample:\n" + string.Join("\n", sampleWarnings));
        }

        const string UnityPackage = "packages/unity/com.nimblefox.multiplayer";

        [Fact(DisplayName = "The Unity package lists the sample and has the SDK's version")]
        public void PackageListsTheSample()
        {
            var package = Oracles.Json(Path.Combine("..", UnityPackage, "package.json"));
            var sdk = Oracles.Json(Path.Combine("..", "packages", "js", "package.json"));
            Assert.Equal(sdk.GetProperty("version").GetString(), package.GetProperty("version").GetString());
            Assert.True(package.TryGetProperty("samples", out var samples), "package.json has samples");
            Assert.Contains(samples.EnumerateArray(), s => s.GetProperty("path").GetString() == "Samples~/FriendsInvite");
        }
    }
}
