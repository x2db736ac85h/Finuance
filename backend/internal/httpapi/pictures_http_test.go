package httpapi

import (
	"bytes"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"strings"
	"testing"

	"github.com/x2db736ac85h/finuance/backend/internal/config"
)

// squareJPEG is a picture of w × h pixels in one colour.
func squareJPEG(t *testing.T, w, h int, shade uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, color.RGBA{R: shade, G: uint8(x), B: uint8(y), A: 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// TestProfilePictureHTTP: a person sets, replaces and removes their picture (Phase 28); it is seen
// by them, by a friend and by an active fellow member of a shared group, and by nobody else: a
// stranger, an invited person, a former friend and a former member get the same 404 as for a
// person without a picture.
func TestProfilePictureHTTP(t *testing.T) {
	e := newTestEnv(t, nil, false)
	alex, bo, cy, out := named(t, e, "alex", "Alex"), named(t, e, "bo", "Bo"), named(t, e, "cy", "Cy"), named(t, e, "out", "Out")
	alexID, boID := e.userID(t, alex), e.userID(t, bo)
	picture := "/users/" + alexID + "/picture"
	sees := func(b *browser, who string, want bool) {
		t.Helper()
		got := b.do("GET", picture, nil)
		listed := strings.Contains(b.do("GET", "/pictures", nil).raw, alexID)
		if want && (got.code != 200 || got.header.Get("Content-Type") != "image/jpeg" || !listed) {
			t.Errorf("%s: %d %s, listed %v; want the picture", who, got.code, got.header.Get("Content-Type"), listed)
		}
		if !want && (got.code != 404 || listed) {
			t.Errorf("%s: %d, listed %v; want 404 and not listed", who, got.code, listed)
		}
	}
	put := func(b *browser, data []byte) resp {
		return b.raw(http.MethodPut, "/me/picture", "image/jpeg", bytes.NewReader(data))
	}

	// nobody has one yet: 404 for the person too
	sees(alex, "Alex before", false)
	// what is not a small square JPEG is refused
	for name, data := range map[string][]byte{
		"not a JPEG":   []byte("GIF89a not a picture"),
		"not square":   squareJPEG(t, 200, 100, 1),
		"too large":    squareJPEG(t, 400, 400, 1),
		"too small":    squareJPEG(t, 16, 16, 1),
		"broken":       squareJPEG(t, 64, 64, 1)[:200],
		"empty":        {},
		"over the cap": append(squareJPEG(t, 64, 64, 1), make([]byte, 600<<10)...),
	} {
		if r := put(alex, data); r.code != 422 && r.code != 413 {
			t.Errorf("%s: %d %s", name, r.code, r.raw)
		}
	}
	sees(alex, "Alex after refusals", false)

	first := put(alex, squareJPEG(t, 256, 256, 10))
	expect(t, first, 200, "")
	if first.body["userId"] != alexID || first.body["version"] != float64(1) {
		t.Fatalf("stored = %v", first.body)
	}
	got := alex.do("GET", picture, nil)
	if got.code != 200 || !bytes.HasPrefix([]byte(got.raw), []byte{0xff, 0xd8}) || got.header.Get("ETag") != `"1"` ||
		got.header.Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("the picture: %d, ETag %q, Cache-Control %q", got.code, got.header.Get("ETag"), got.header.Get("Cache-Control"))
	}
	// the caller's copy is current: 304 without a body; another version: the picture
	alex.header["If-None-Match"] = `"1"`
	if r := alex.do("GET", picture, nil); r.code != 304 || r.raw != "" {
		t.Errorf("If-None-Match with the current version: %d, %d bytes", r.code, len(r.raw))
	}
	second := put(alex, squareJPEG(t, 128, 128, 200))
	if second.body["version"] != float64(2) {
		t.Errorf("replaced = %v", second.body)
	}
	if r := alex.do("GET", picture, nil); r.code != 200 || r.header.Get("ETag") != `"2"` {
		t.Errorf("after a new picture the old tag got %d %s", r.code, r.header.Get("ETag"))
	}
	delete(alex.header, "If-None-Match")

	// who sees it: strangers don't
	sees(bo, "Bo, a stranger", false)
	sees(out, "Out, a stranger", false)
	// a friend does; the friend's own (missing) picture is still a 404 for Alex
	befriendHTTP(t, alex, bo)
	sees(bo, "Bo, a friend", true)
	expect(t, alex.do("GET", "/users/"+boID+"/picture", nil), 404, "not_found")
	sees(out, "Out, still a stranger", false)

	// a fellow member who is not a friend: Cy is Bo's friend, in Bo's group with Alex
	befriendHTTP(t, bo, cy)
	g := bo.do("POST", "/shared-groups", map[string]any{"name": "Trip", "kind": "trip"})
	expect(t, g, 201, "")
	gid := g.body["id"].(string)
	expect(t, bo.do("POST", "/shared-groups/"+gid+"/invites", map[string]any{"friendId": friendID(t, bo, "Alex")}), 201, "")
	expect(t, bo.do("POST", "/shared-groups/"+gid+"/invites", map[string]any{"friendId": friendID(t, bo, "Cy")}), 201, "")
	sees(cy, "Cy, both only invited", false)
	expect(t, alex.do("POST", "/shared-groups/"+gid+"/accept", nil), 200, "")
	sees(cy, "Cy, invited while Alex is a member", false)
	// in the group's detail a member is named by a member id; an invited person sees no pictures
	memberPicture := func(b *browser) (path string, has bool) {
		t.Helper()
		d := b.do("GET", "/shared-groups/"+gid, nil)
		expect(t, d, 200, "")
		for _, m := range d.body["members"].([]any) {
			if m := m.(map[string]any); m["displayName"] == "Alex" {
				_, has = m["pictureVersion"]
				return "/shared-groups/" + gid + "/members/" + m["id"].(string) + "/picture", has
			}
		}
		t.Fatal("Alex is not among the members")
		return "", false
	}
	path, has := memberPicture(cy)
	if has || cy.do("GET", path, nil).code != 404 {
		t.Error("an invited person sees a member's picture")
	}
	expect(t, cy.do("POST", "/shared-groups/"+gid+"/accept", nil), 200, "")
	sees(cy, "Cy, a fellow member", true)
	if _, has := memberPicture(cy); !has {
		t.Error("a fellow member's detail lacks Alex's pictureVersion")
	}
	if r := cy.do("GET", path, nil); r.code != 200 || r.header.Get("Content-Type") != "image/jpeg" || r.header.Get("ETag") != `"2"` {
		t.Errorf("a member's picture by member id: %d %s", r.code, r.header.Get("ETag"))
	}
	expect(t, out.do("GET", path, nil), 404, "not_found")

	// the friendship ends: Bo still shares the group; Bo leaves it: nothing left
	expect(t, alex.do("DELETE", "/friends/"+friendID(t, alex, "Bo"), nil), 204, "")
	sees(bo, "Bo, no friend but the group's owner", true)
	expect(t, cy.do("POST", "/shared-groups/"+gid+"/leave", nil), 204, "")
	sees(cy, "Cy, who left the group", false)
	expect(t, cy.do("GET", path, nil), 404, "not_found")

	// only the person writes: nobody else's request reaches Alex's picture, and removing is theirs
	expect(t, bo.do("DELETE", "/me/picture", nil), 204, "") // Bo's own (none): fine
	sees(alex, "Alex after Bo's delete", true)
	expect(t, alex.do("DELETE", "/me/picture", nil), 204, "")
	sees(alex, "Alex after removing it", false)
	sees(bo, "Bo after Alex removed it", false)
	expect(t, alex.do("DELETE", "/me/picture", nil), 204, "")
}

// TestProfilePictureOffInTheDemo: the demo's accounts are shared by strangers, so nobody uploads a
// picture there.
func TestProfilePictureOffInTheDemo(t *testing.T) {
	e := newTestEnv(t, func(c *config.Config) { c.DemoMode = true }, false)
	b := named(t, e, "demo", "Demo")
	r := b.raw(http.MethodPut, "/me/picture", "image/jpeg", bytes.NewReader(squareJPEG(t, 64, 64, 1)))
	if r.code != 403 {
		t.Errorf("a picture on a demo instance: %d %s", r.code, r.raw)
	}
}
