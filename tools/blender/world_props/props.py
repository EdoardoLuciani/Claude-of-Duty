"""The prop library: every world prop by id."""
import containers
import cover
import debris
import fixtures
import furniture
import nature
import services
import training
import vehicle

MODULES = [containers, cover, fixtures, furniture, nature, services, training, vehicle, debris]


def library():
    return [build() for module in MODULES for build in module.ALL]
