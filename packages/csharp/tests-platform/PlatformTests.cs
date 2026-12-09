// Tests: the Unity platform package's C#: the general call over the .jslib's lines, and the typed services.

using System.Collections.Generic;
using System.Threading.Tasks;
using NimbleFox.Platform;
using Xunit;

namespace NimbleFox.Platform.Tests
{
    sealed class FakeHost : NimbleFoxPlatform.IHost
    {
        public readonly List<(int id, string target, string method, string args)> Requests = new List<(int, string, string, string)>();
        public readonly List<(int sub, string target, string evt)> Listens = new List<(int, string, string)>();
        public readonly List<int> Unlistens = new List<int>();

        public void Request(int id, string target, string method, string argsJson) => Requests.Add((id, target, method, argsJson));
        public void Listen(int sub, string target, string evt) => Listens.Add((sub, target, evt));
        public void Unlisten(int sub) => Unlistens.Add(sub);

        /// <summary>Answers the newest request with a value, as the .jslib's A line does.</summary>
        public void Answer(string valueJson) => NimbleFoxPlatform.Receive($"A\t{Requests[^1].id}\t1\t\t0\t0\t\t{valueJson}");
    }

    public class PlatformTests
    {
        static FakeHost Host()
        {
            var host = new FakeHost();
            NimbleFoxPlatform.Reset(host);
            NimbleFoxSaves.Reset();
            return host;
        }

        [Fact]
        public async Task Without_the_bridge_calls_are_UNAVAILABLE_and_saves_stay_in_memory()
        {
            NimbleFoxPlatform.Reset();
            NimbleFoxSaves.Reset();
            Assert.False(NimbleFoxPlatform.Available);
            var e = await Assert.ThrowsAsync<NimbleFoxException>(() => NimbleFoxLeaderboards.SubmitAsync("best", 1));
            Assert.Equal("UNAVAILABLE", e.Code);
            Assert.Null(await NimbleFoxSaves.LoadAsync());
            Assert.True(await NimbleFoxSaves.SaveAsync("{\"level\":3}"));
            Assert.Equal("{\"level\":3}", await NimbleFoxSaves.LoadAsync());
            Assert.Equal("local", await NimbleFoxSaves.StatusAsync());
        }

        [Fact]
        public async Task A_score_is_sent_as_JSON_arguments_and_its_answer_is_typed()
        {
            var host = Host();
            var submit = NimbleFoxLeaderboards.SubmitAsync("best", 4200.5, "{\"car\":\"red\"}");
            Assert.Equal(("leaderboards", "submit", "[\"best\",4200.5,{\"meta\":{\"car\":\"red\"}}]"), (host.Requests[0].target, host.Requests[0].method, host.Requests[0].args));
            host.Answer("{\"rank\":3,\"best\":4200.5,\"isBest\":true}");
            var r = await submit;
            Assert.Equal(3, r.rank);
            Assert.Equal(4200.5, r.best);
            Assert.True(r.isBest);
        }

        [Fact]
        public async Task A_board_reads_its_rows_and_me_is_null_without_a_score()
        {
            var host = Host();
            var get = NimbleFoxLeaderboards.GetAsync("best", "around", 5);
            Assert.Equal("[\"best\",{\"scope\":\"around\",\"count\":5}]", host.Requests[0].args);
            host.Answer("{\"entries\":[{\"rank\":1,\"pid\":\"p1\",\"name\":\"Ada\",\"score\":9,\"meta\":{\"x\":1},\"you\":false}],\"me\":null}");
            var board = await get;
            Assert.Single(board.entries);
            Assert.Equal("Ada", board.entries[0].name);
            Assert.Null(board.Me);
        }

        [Fact]
        public async Task A_refusal_raises_its_code_retryable_and_wait()
        {
            var host = Host();
            var submit = NimbleFoxLeaderboards.SubmitAsync("best", 1);
            NimbleFoxPlatform.Receive($"A\t{host.Requests[0].id}\t0\tRATE_LIMITED\t1\t9000\tOne score per board every 10 seconds.\tnull");
            var e = await Assert.ThrowsAsync<NimbleFoxException>(() => submit);
            Assert.Equal(("RATE_LIMITED", true, 9000), (e.Code, e.Retryable, e.RetryAfterMs));
            Assert.Equal("One score per board every 10 seconds.", e.Message);
        }

        [Fact]
        public async Task An_achievement_result_reads_new_as_isNew_and_a_list_is_an_array()
        {
            var host = Host();
            var unlock = NimbleFoxAchievements.UnlockAsync("first_win");
            Assert.Equal("[\"first_win\"]", host.Requests[0].args);
            host.Answer("{\"value\":1,\"unlocked\":true,\"new\":true}");
            Assert.True((await unlock).isNew);
            var list = NimbleFoxAchievements.ListAsync();
            host.Answer("[{\"id\":\"first_win\",\"title\":\"First win\",\"value\":1,\"unlocked\":true},{\"id\":\"secret\",\"hidden\":true,\"value\":0,\"unlocked\":false}]");
            var all = await list;
            Assert.Equal(new[] { "first_win", "secret" }, new[] { all[0].id, all[1].id });
            Assert.True(all[1].hidden);
        }

        [Fact]
        public async Task Saves_and_data_pass_the_game_s_JSON_through_unchanged()
        {
            var host = Host();
            var load = NimbleFoxSaves.LoadAsync();
            host.Answer("null");
            Assert.Null(await load);
            var save = NimbleFoxSaves.SaveAsync("{\"level\":3}", 3);
            Assert.Equal("[{\"level\":3},{\"progress\":3}]", host.Requests[1].args);
            host.Answer("true");
            Assert.True(await save);
            var set = NimbleFoxData.SetAsync("deck", "[1,2]", "r1");
            Assert.Equal("[\"deck\",[1,2],{\"ifRevision\":\"r1\"}]", host.Requests[2].args);
            host.Answer("{\"revision\":\"r2\"}");
            Assert.Equal("r2", (await set).revision);
            var get = NimbleFoxData.GetAsync("deck");
            host.Answer("[1,2]");
            Assert.Equal("[1,2]", await get);
        }

        [Fact]
        public async Task The_player_and_sign_in_are_typed()
        {
            var host = Host();
            var get = NimbleFoxPlayer.GetAsync();
            host.Answer("{\"id\":null,\"name\":\"Guest\",\"guest\":true,\"canSignIn\":true}");
            var p = await get;
            Assert.Equal(("Guest", true, true), (p.name, p.guest, p.canSignIn));
            Assert.Null(p.id);
            var signIn = NimbleFoxPlayer.SignInAsync();
            host.Answer("{\"signedIn\":false,\"reason\":\"cancelled\"}");
            Assert.Equal("cancelled", (await signIn).reason);
        }

        [Fact]
        public void Events_reach_their_listener_until_unlisten_and_an_X_line_drops_it()
        {
            var host = Host();
            var got = new List<string>();
            var sub = NimbleFoxPlatform.Listen("data", "onRefused", got.Add);
            Assert.Equal((sub, "data", "onRefused"), host.Listens[0]);
            NimbleFoxPlatform.Receive($"E\t{sub}\t[{{\"key\":\"deck\",\"code\":\"TOO_LARGE\"}}]");
            NimbleFoxPlatform.Unlisten(sub);
            NimbleFoxPlatform.Receive($"E\t{sub}\t[]");
            Assert.Equal(new[] { "[{\"key\":\"deck\",\"code\":\"TOO_LARGE\"}]" }, got);
            Assert.Equal(new[] { sub }, host.Unlistens);
            var other = NimbleFoxPlatform.Listen("nothing", "onRefused", got.Add);
            NimbleFoxPlatform.Receive($"X\t{other}\tThe SDK has no nothing.");
            NimbleFoxPlatform.Receive($"E\t{other}\t[1]");
            Assert.Single(got);
        }

        [Fact]
        public void Strings_are_escaped_and_numbers_are_invariant()
        {
            Assert.Equal("\"a\\\"b\\\\c\\n\\u0001\"", JsonText.Str("a\"b\\c\n\u0001"));
            Assert.Equal("null", JsonText.Str(null));
            var culture = System.Globalization.CultureInfo.CurrentCulture;
            try
            {
                System.Globalization.CultureInfo.CurrentCulture = new System.Globalization.CultureInfo("fi-FI");
                Assert.Equal("0.5", JsonText.Num(0.5));
            }
            finally
            {
                System.Globalization.CultureInfo.CurrentCulture = culture;
            }
            Assert.Throws<System.ArgumentException>(() => JsonText.Num(double.NaN));
        }

        [Fact]
        public void Lines_for_unknown_or_settled_calls_are_ignored()
        {
            Host();
            NimbleFoxPlatform.Receive("A\t999\t1\t\t0\t0\t\t1");
            NimbleFoxPlatform.Receive("garbage");
            NimbleFoxPlatform.Receive("");
            NimbleFoxPlatform.Receive(null);
        }
    }
}
